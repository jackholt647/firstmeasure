import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { can, hasPermission, requirePlatformAuth, type PlatformAuthContext } from "../platform/auth.js";
import { badRequest } from "../platform/errors.js";
import type { JsonObject } from "../platform/storage.js";
import { nextTodos, stageTimes } from "./work-source.js";
import { leadEnds } from "./ends.js";
import { appointmentRows, contactRows, crmSources, followUpRows, opportunityRows, projectRows, CRM_COLLECTIONS, ROWLESS_COLLECTIONS, type CrmCollection } from "./records.js";
import { canManageSharedViews, collectionOffered, collectionPermission, deleteView, listViews, matchingRows, readsFor, readView, runPage, runQuery, saveView, setViewPreference, viewDefinitionSchema, type CrmReads, type ViewDefinition } from "./views.js";
import { readSourceCatalog, saveSourceCatalog, listSpend, saveSpend, deleteSpend, withPaths } from "./sources.js";
import { readFunnel, saveFunnel, projectMilestones, milestoneFields, funnelReport, type FunnelGroup } from "./funnel.js";
import { recordResult, resultOutcomes, lastResults, projectResults } from "./results.js";
import { cancelSaleInWindow, readRescission, saveRescission } from "./rescission.js";
import { applyCrmPreset, ensureBaseViews, ensurePipelineViews, INDUSTRY_PACKS, isIndustryPack, sizeTier } from "./presets.js";
import { readRouting, saveRouting, ROUTING_PROGRAM, SCORING_PROGRAM, ROUTING_FIELDS } from "./routing.js";
import { contactRulesAsRules, readContactRules, saveContactRules } from "./contact-rules.js";
import { ensureCrmConversation } from "./assistant.js";
import { automationTotals, leadAutomationActivity } from "./automation-activity.js";
import { upcomingContactDates } from "./scheduled-actions.js";
import { VIEW_KIND_IDS, viewKindInfo, type ViewKindId } from "./kinds/index.js";
import { registerViewKindRoutes } from "./kinds/api.js";
import { createScheduleAction, deleteScheduleAction, listActionEvents, saveLayerDepartments, scheduleLayers, updateScheduleAction } from "../scheduling/actions.js";
import { rowAccess } from "./records.js";
import { listDocuments, readDocument } from "../platform/storage.js";
import { notFound } from "../platform/errors.js";

// The CRM routes (docs/architecture/crm.md). Every collection row is filtered by the
// caller's branch scope and department access before a view's filter runs; nothing here
// writes a contact, project or plan except through results, which reuse existing writers.

const text = (value: unknown) => String(value ?? "").trim();
const object = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const param = (request: { params: unknown }, key: string) => text(object(request.params)[key]);
/** Every CRM route belongs to the CRM tab (docs/architecture/app-experience.md); intake and scope steps read CRM settings in-process, not through these routes. */
const CRM_APP = ["portal.crm"];

const COLLECTION_INFO: Record<CrmCollection, { label: string; term: string; icon: string; kind?: boolean }> = {
  ...Object.fromEntries(VIEW_KIND_IDS.map(id => [id, viewKindInfo(id)])) as Record<ViewKindId, ReturnType<typeof viewKindInfo>>,
  opportunities: { label: "Leads", term: "crm.leads", icon: "fa-bullseye" },
  contacts: { label: "Contacts", term: "contacts.contacts", icon: "fa-address-book" },
  follow_ups: { label: "Follow-ups", term: "crm.follow_ups", icon: "fa-phone" },
  appointments: { label: "Appointments", term: "crm.appointments", icon: "fa-calendar-check" },
  projects: { label: "Projects", term: "projects.projects", icon: "fa-helmet-safety" },
  outreach: { label: "Outreach", term: "crm.outreach", icon: "fa-bullhorn" },
  assistant: { label: "Assistant", term: "crm.assistant_view", icon: "fa-wand-magic-sparkles" }
};

async function features(ctx: PlatformAuthContext) {
  const keys = ["crm.views", "crm.worklists", "crm.sources", "crm.source_spend", "crm.funnel", "crm.rescission", "scheduling.appointment_slots", "crm.call_lists"] as const;
  const values = await Promise.all(keys.map(key => can(ctx, key).catch(() => false)));
  return Object.fromEntries(keys.map((key, i) => [key.replace(/^crm\./, "").replace(/^scheduling\./, ""), values[i] === true]));
}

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
 * the request uses; such a field is then not to be trusted or sent. Without it every field is filled in.
 */
export async function collectionFor(ctx: PlatformAuthContext | null, orgId: string, collection: CrmCollection, options: { withMilestones?: boolean; reads?: CrmReads; timing?: CrmTiming } = {}) {
  const timing = options.timing || new CrmTiming();
  // An outreach view lists nothing (what it holds is what goes out, the Schedule widget on its overview), nor does the assistant's.
  if (ROWLESS_COLLECTIONS.includes(collection)) return { rows: [], fields: [], labels: {} };
  const rowsOf = ["opportunities", "projects"].includes(collection), leads = collection === "opportunities";
  const wants = (read: keyof CrmReads) => rowsOf && (!options.reads || options.reads[read]);
  const none = Promise.resolve(new Map<string, string>());
  const [src, catalog, touches, followUps, stageEntered, milestones] = await Promise.all([
    timing.time("sources", crmSources(orgId, timing)),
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

/** The pipeline map of a view's rows: one collection read, one scope template read and one inventory read. */
export async function readCrmMap(ctx: PlatformAuthContext, orgId: string, collection: CrmCollection, definition: JsonObject, search?: string, timing = new CrmTiming()) {
  const { buildCrmMap } = await import("./map.js");
  const { readAutomationEntries, pinnedFieldValue } = await import("../automations/inventory.js");
  const { listScopeTemplates } = await import("../scopes/storage.js");
  const { isSalesTemplate } = await import("../scopes/categories.js");
  const [result, templates, entries, contactRules] = await Promise.all([
    collectionFor(ctx, orgId, collection, { withMilestones: false, reads: readsFor(definition as Partial<ViewDefinition>, ["days_in_stage", "stage_entered_at"]), timing }),
    // Contacts read them too: a contact pipeline can hand off to a scope pipeline (the map's `linked`).
    ["opportunities", "contacts", "projects"].includes(collection) ? listScopeTemplates(orgId, "default", { include_disabled: true }).catch(() => [] as JsonObject[]) : Promise.resolve([] as JsonObject[]),
    timing.time("automation_entries", readAutomationEntries(orgId, "default").catch(() => [])),
    collection === "contacts" ? readContactRules(orgId).then(contactRulesAsRules).catch(() => [] as JsonObject[]) : Promise.resolve([] as JsonObject[])
  ]);
  const { rows, definition: parsed } = matchingRows(result, { definition, search }, ctx);
  // The Lost lane counts every visible lead's loss, not only the view's rows: a view usually shows open leads.
  const { recentLosses, LOST_WINDOW_DAYS } = await import("./lost.js");
  const { readSourceCatalog, withPaths } = await import("./sources.js");
  const { readIntakeRouting, matchIntakeRule, defaultIntakeEntry } = await import("../scopes/router.js");
  const { CANCELLED_IN_WINDOW_REASON } = await import("./rescission.js");
  const leads = collection === "opportunities";
  const valueOf = new Map(result.rows.map(row => [text(row.project_id), Number(row.value_cents) || 0]));
  const editable = hasPermission(ctx, "manage_company_settings");
  const [losses, catalog, routing, openCounts] = await Promise.all([
    leads ? timing.time("losses", () => recentLosses(orgId, valueOf)) : undefined,
    leads ? timing.time("source_catalog", () => readSourceCatalog(orgId).catch(() => null)) : null,
    leads ? timing.time("routing", () => readIntakeRouting(orgId, "default").catch(() => null)) : null,
    // Every open lead of each pipeline (not only the view's rows): the "apply to the N leads" count, for editors.
    editable && ["opportunities", "projects"].includes(collection) ? timing.time("open_counts", async () => (await import("../work/storage.js")).countOpenPlansByTemplate(orgId, "default")) : undefined
  ]);
  const intake = routing ? {
    rule: (context: JsonObject) => { const rule = matchIntakeRule(routing as unknown as JsonObject, context); return rule ? { id: text(rule.id), entry: text(rule.entry), template_id: text(rule.template_id), stage_id: text(rule.stage_id) } : null; },
    fallback: defaultIntakeEntry(routing as unknown as JsonObject)
  } : undefined;
  return buildCrmMap({
    sources: catalog ? withPaths(catalog.sources) : undefined, intake,
    cancelledReason: CANCELLED_IN_WINDOW_REASON,
    collection, result, rows, definition: parsed, templates: templates as JsonObject[],
    salesTemplateIds: (templates as JsonObject[]).filter(t => t.enabled !== false && isSalesTemplate(t.definition)).map(t => text(t.id)),
    salesCategoryIds: (templates as JsonObject[]).filter(t => isSalesTemplate(t.definition)).map(t => text(t.id)),
    losses, lostWindowDays: LOST_WINDOW_DAYS,
    entries, contactRules, pinnedFieldValue, automationsVisible: hasPermission(ctx, "manage_company_settings"),
    // Editing stages from the map is editing the scope template: the same permission the scope editor needs.
    editable, openCounts
  });
}

/** Which projects one viewer may see, for reads that count across projects. */
export async function visibleProjects(ctx: PlatformAuthContext | null, orgId: string) {
  if (!ctx) return () => true;
  const access = rowAccess(ctx);
  const allowed = new Set((await listDocuments(orgId, "projects")).filter(doc => access.project({ ...object(doc.data), id: doc.id })).map(doc => doc.id));
  return (projectId: string) => allowed.has(projectId);
}

function assertCollection(value: unknown): CrmCollection {
  const id = text(value) as CrmCollection;
  if (!CRM_COLLECTIONS.includes(id)) throw badRequest("crm_collection_unknown", "Choose people, projects, to-dos, appointments, photos, activity, team, outreach or the assistant.");
  return id;
}

export async function registerCrmAppApi(app: FastifyInstance) {
  app.get("/", async () => ({ ok: true, api: "crm" }));

  app.get("/organizations/:orgId/meta", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const offered = new Map(await Promise.all(["assistant", ...VIEW_KIND_IDS].map(async id => [id, await collectionOffered(ctx, id)] as const))), assistant = offered.get("assistant") === true;
    const collections = CRM_COLLECTIONS.filter(c => offered.has(c) ? offered.get(c) : hasPermission(ctx, collectionPermission(c))).map(id => ({ id, ...COLLECTION_INFO[id] }));
    return { ok: true, collections, features: await features(ctx), can_share_views: canManageSharedViews(ctx), assistant, outcomes: await resultOutcomes(orgId, ctx.branchId || "default"), user_id: ctx.userId };
  });

  registerViewKindRoutes(app);

  app.get("/organizations/:orgId/views", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    await ensureBaseViews(orgId);
    await ensurePipelineViews(orgId);
    return { ok: true, views: (await listViews(ctx)).filter(v => hasPermission(ctx, collectionPermission(v.collection))) };
  });
  app.post("/organizations/:orgId/views", async (request, reply) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    const body = object(request.body);
    if (!hasPermission(ctx, collectionPermission(text(body.collection)))) throw badRequest("crm_collection_denied", "You cannot see that collection.");
    reply.code(201);
    return { ok: true, view: await saveView(ctx, "", body) };
  });
  app.put("/organizations/:orgId/views/:viewId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    // A view can change what it lists (View › Display); the new collection must be one this person may see.
    if (!hasPermission(ctx, collectionPermission(text(object(request.body).collection)))) throw badRequest("crm_collection_denied", "You cannot see that collection.");
    return { ok: true, view: await saveView(ctx, param(request, "viewId"), request.body) };
  });
  app.delete("/organizations/:orgId/views/:viewId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    return { ok: true, ...(await deleteView(ctx, param(request, "viewId"))) };
  });
  app.put("/organizations/:orgId/views/:viewId/preference", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    return { ok: true, ...(await setViewPreference(ctx, param(request, "viewId"), request.body)) };
  });

  // ---- Suggestions: what New view starts from (crm/suggestions.ts) ----
  app.get("/organizations/:orgId/view-suggestions", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const { listSuggestions } = await import("./suggestions.js");
    return { ok: true, ...(await listSuggestions(ctx)) };
  });
  app.put("/organizations/:orgId/view-suggestions/:suggestionId/pin", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    const { pinSuggestion } = await import("./suggestions.js");
    return { ok: true, ...(await pinSuggestion(ctx, param(request, "suggestionId"), request.body)) };
  });

  // ---- Scheduled actions: action events (docs/architecture/schedule-events.md, "Action events and layers") ----
  app.get("/organizations/:orgId/schedule-actions", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const query = object(request.query);
    const from = Date.parse(text(query.from)), until = Date.parse(text(query.until));
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from || until - from > 62 * 86_400_000) throw badRequest("schedule_actions_range", "Ask for a range of at most 62 days (from, until).");
    // `view_id` with `dates=<days>` adds contact date automations (birthdays) of that view's rows, as light markers.
    const viewId = text(query.view_id), days = Math.min(400, Math.max(0, Number(query.dates) || 0));
    const contactDates = viewId && days ? await upcomingContactDates(ctx, viewId, days).catch(() => []) : [];
    return { ok: true, items: await listActionEvents(ctx, { from, until }), layers: await scheduleLayers(orgId), contact_dates: contactDates, can_manage: canManageSharedViews(ctx), user_id: ctx.userId };
  });
  app.post("/organizations/:orgId/schedule-actions", async (request, reply) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    reply.code(201);
    return { ok: true, action: await createScheduleAction(ctx, request.body) };
  });
  app.patch("/organizations/:orgId/schedule-actions/:actionId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    return { ok: true, action: await updateScheduleAction(ctx, param(request, "actionId"), request.body) };
  });
  app.delete("/organizations/:orgId/schedule-actions/:actionId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    const raw = text(object(request.query).expected_revision);
    return { ok: true, ...(await deleteScheduleAction(ctx, param(request, "actionId"), raw ? Number(raw) : undefined)) };
  });
  // Layers are read by Scheduling too, so only a signed-in member is needed; who sees a layer's events is the events' own rule.
  app.get("/organizations/:orgId/schedule-layers", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { orgId });
    return { ok: true, layers: await scheduleLayers(orgId) };
  });
  app.put("/organizations/:orgId/schedule-layers/:layerId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { orgId, csrf: true, permission: "manage_company_settings" });
    return { ok: true, layer: await saveLayerDepartments(ctx, param(request, "layerId"), request.body) };
  });

  /** The person's private assistant conversation the CRM tab's AI bar used (crm/assistant.ts; no longer opened since GP-362). */
  app.post("/organizations/:orgId/assistant/conversation", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, capability: "crm.views" });
    return { ok: true, thread: await ensureCrmConversation(ctx) };
  });

  /** Rows of a collection through a saved view, a definition sent by the browser (an unsaved change), or both. */
  app.post("/organizations/:orgId/query", async (request, reply) => {
    const orgId = param(request, "orgId");
    const body = z.object({
      collection: z.string().trim().max(40).optional(), view_id: z.string().trim().max(120).optional(),
      definition: viewDefinitionSchema.partial().optional(), search: z.string().max(200).optional(),
      offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(1000).optional(),
      // What a layout draws (docs/architecture/crm.md, "What a query sends"). Without these: whole rows, as one list.
      row_fields: z.array(z.string().trim().min(1).max(200)).max(80).optional(),
      per_group: z.number().int().min(1).max(200).optional(), group_limits: z.record(z.number().int().min(0).max(1000)).optional(),
      group: z.string().max(400).optional(), ends: z.boolean().optional(), fields_key: z.string().max(40).optional()
    }).strict().parse(request.body ?? {});
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const view = body.view_id ? await readView(ctx, body.view_id) : null;
    const collection = assertCollection(body.collection || view?.collection);
    if (!hasPermission(ctx, collectionPermission(collection))) throw badRequest("crm_collection_denied", "You cannot see that collection.");
    const definition = { ...(view?.definition || {}), ...(body.definition || {}) };
    const timing = new CrmTiming();
    const paged = !!(body.row_fields || body.per_group || body.group !== undefined || body.fields_key);
    const reads = readsFor(definition as Partial<ViewDefinition>, body.row_fields);
    const result = await collectionFor(ctx, orgId, collection, { withMilestones: await can(ctx, "crm.funnel").catch(() => false), reads, timing });
    const input = { definition, search: body.search, offset: body.offset, limit: body.limit };
    // Lost and Cancelled are drawn beside a leads view's stages; only a request for groups can hold them.
    const ends = body.ends && collection === "opportunities" && (body.per_group || body.group !== undefined);
    const page = paged ? await timing.time("page", runPage(result, { ...input, per_group: body.per_group, group_limits: body.group_limits, group: body.group, row_fields: body.row_fields, fields_key: body.fields_key }, ctx,
      ends ? { ends: (matched, parsed) => leadEnds(orgId, result, matched, parsed, ctx) } : {})) : await timing.time("page", async () => runQuery(result, input, ctx));
    const answer = { ok: true, collection, view_id: view?.id || "", ...page };
    reply.header("Server-Timing", timing.header());
    return answer;
  });

  /**
   * How many rows each of several saved views has (the rail's counts), building each collection once for all of them.
   * A count is the `total` /query gives for that view, with the same access; a view the caller cannot read or whose
   * collection they cannot see is left out.
   */
  app.post("/organizations/:orgId/counts", async (request, reply) => {
    const orgId = param(request, "orgId");
    const body = z.object({ view_ids: z.array(z.string().trim().min(1).max(120)).max(40) }).strict().parse(request.body ?? {});
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const timing = new CrmTiming();
    const withMilestones = await can(ctx, "crm.funnel").catch(() => false);
    const views = (await Promise.all([...new Set(body.view_ids)].map(id => readView(ctx, id).catch(() => null))))
      .filter((view): view is NonNullable<typeof view> => !!view && hasPermission(ctx, collectionPermission(view.collection)));
    const built = new Map<string, Promise<Awaited<ReturnType<typeof collectionFor>>>>();
    // A count needs only what a view's filter names; one read of a collection serves every view of it.
    const readsOf = (collection: string) => views.filter(view => view.collection === collection).map(view => readsFor({ filter: view.definition.filter }, [])!)
      .reduce((all, own) => Object.fromEntries(Object.keys(all).map(key => [key, all[key as keyof CrmReads] || own[key as keyof CrmReads]])) as CrmReads);
    const counts: Record<string, number> = {};
    for (const view of views) {
      const collection = assertCollection(view.collection);
      if (!built.has(collection)) built.set(collection, collectionFor(ctx, orgId, collection, { withMilestones, reads: readsOf(collection), timing }));
      try { counts[view.id] = matchingRows(await built.get(collection)!, { definition: view.definition }, ctx).rows.length; }
      catch { /* a view whose filter no longer parses has no count, as its /query fails */ }
    }
    reply.header("Server-Timing", timing.header());
    return { ok: true, counts };
  });

  /**
   * The pipeline map for a view (docs/architecture/crm-overview.md, "Pipeline widget"): the same body and access as
   * /query. Counts of automations are for anyone who can query the view; the refs on its arrows only for someone who
   * can open the automations inventory (`automations_visible`).
   */
  app.post("/organizations/:orgId/map", async (request, reply) => {
    const orgId = param(request, "orgId");
    const body = z.object({
      collection: z.string().trim().max(40).optional(), view_id: z.string().trim().max(120).optional(),
      definition: viewDefinitionSchema.partial().optional(), search: z.string().max(200).optional(),
      offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(1000).optional()
    }).strict().parse(request.body ?? {});
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.views" });
    const view = body.view_id ? await readView(ctx, body.view_id) : null;
    const collection = assertCollection(body.collection || view?.collection);
    if (!hasPermission(ctx, collectionPermission(collection))) throw badRequest("crm_collection_denied", "You cannot see that collection.");
    const definition = { ...(view?.definition || {}), ...(body.definition || {}) };
    const timing = new CrmTiming();
    const map = await readCrmMap(ctx, orgId, collection, definition, body.search, timing);
    reply.header("Server-Timing", timing.header());
    return { ...map, collection, view_id: view?.id || "" };
  });

  // ---- Editing a pipeline's stages from the map (crm/pipeline-edit.ts; docs/architecture/crm-overview.md) ----
  /** The leads (open instances) a pipeline edit could also be pushed to: "Also apply to the N leads already in it?" */
  app.get("/organizations/:orgId/pipelines/:templateId/instances", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    const { updateScopeInstances } = await import("../scopes/instances.js");
    // `?count_only=1`: just how many (one indexed count), for the question before a save.
    if (["1", "true"].includes(String((request.query as JsonObject | undefined)?.count_only ?? ""))) {
      const { countOpenPlansByTemplate } = await import("../work/storage.js");
      return { ok: true, open: (await countOpenPlansByTemplate(orgId, "default")).get(param(request, "templateId")) || 0 };
    }
    const preview = await updateScopeInstances(orgId, "default", param(request, "templateId"), { mode: "preview" }) as JsonObject;
    const instances = Array.isArray(preview.instances) ? preview.instances : Array.isArray(preview.results) ? preview.results : [];
    return { ok: true, open: instances.length, ...preview };
  });
  app.post("/organizations/:orgId/pipelines/:templateId/stages", async (request, reply) => {
    const orgId = param(request, "orgId"), templateId = param(request, "templateId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    const stageRef = z.string().trim().min(1).max(200).transform(value => value.startsWith(`${templateId}:`) ? value.slice(templateId.length + 1) : value);
    const common = { stage_id: stageRef, expected_revision: z.number().int().min(0), apply_to_instances: z.enum(["none", "open"]).default("none"), removed_work: z.enum(["keep", "skip"]).optional() };
    const body = z.discriminatedUnion("op", [
      z.object({ op: z.enum(["insert_after", "insert_before", "add_parallel"]), title: z.string().trim().min(1).max(120), color: z.string().trim().max(40).optional(), ...common }).strict(),
      z.object({ op: z.literal("rename"), title: z.string().trim().min(1).max(120), ...common }).strict(),
      // Removing asks what happens to what the stage holds (crm/stage-removal.ts): see …/stages/:stageId/impact.
      z.object({ op: z.literal("remove"), choices: z.unknown().optional(), ...common }).strict()
    ]).parse(request.body ?? {});
    if (body.op === "remove") {
      const { removeStage } = await import("./stage-removal.js");
      try {
        return await removeStage(ctx, templateId, body.stage_id, { expected_revision: body.expected_revision, choices: body.choices, apply_to_instances: body.apply_to_instances, removed_work: body.removed_work });
      } catch (error) {
        // The refusal carries what is missing and the impact, so the editor can ask.
        const failure = error as { code?: string; message?: string; details?: JsonObject };
        if (failure.code !== "choices_required") throw error;
        return reply.code(400).send({ ok: false, statusCode: 400, code: failure.code, message: failure.message, missing: failure.details?.missing, impact: failure.details?.impact });
      }
    }
    const { readScopeTemplate, saveScopeTemplate } = await import("../scopes/storage.js");
    const { applyStageEdit } = await import("./pipeline-edit.js");
    const { withChangeSource } = await import("../history/source.js");
    const { conflict } = await import("../platform/errors.js");
    return await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "crm_pipeline" }, async () => {
      const template = await readScopeTemplate(orgId, "default", templateId) as JsonObject;
      if (Number(template.version || 0) !== body.expected_revision) throw conflict("pipeline_changed", "This pipeline changed since it was read. Reload it.", { revision: Number(template.version || 0) });
      const definition = structuredClone(object(template.definition));
      const { expected_revision: _r, apply_to_instances: _a, removed_work: _w, ...edit } = body;
      const stageId = applyStageEdit(definition, edit as never);
      const saved = await saveScopeTemplate(orgId, "default", { ...definition, expected_version: body.expected_revision }, { publicationAuthorId: ctx.userId }) as JsonObject;
      const revision = Number(saved.version || body.expected_revision + 1);
      if (body.apply_to_instances !== "open") return { ok: true, stage_id: `${templateId}:${stageId}`, revision };
      const { updateScopeInstances } = await import("../scopes/instances.js");
      const instances = await updateScopeInstances(orgId, "default", templateId, { mode: "apply", removed_work: body.removed_work, actor_user_id: ctx.userId });
      return { ok: true, stage_id: `${templateId}:${stageId}`, revision, instances };
    });
  });

  /** What removing a stage would touch, and the choices a remove needs (`needs_choices`). */
  app.get("/organizations/:orgId/pipelines/:templateId/stages/:stageId/impact", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    const { stageImpact } = await import("./stage-removal.js");
    return { ok: true, impact: await stageImpact(ctx, param(request, "templateId"), param(request, "stageId")) };
  });

  // ---- Version history (crm/pipeline-history.ts, work/config-versions.ts) ----
  app.get("/organizations/:orgId/pipelines/:templateId/versions", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    return { ok: true, ...(await (await import("./pipeline-history.js")).pipelineVersions(orgId, param(request, "templateId"))) };
  });
  app.post("/organizations/:orgId/pipelines/:templateId/restore", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    // apply_to_instances and removed_work as on the stages route: undo reuses the edit's answer about running leads.
    const body = z.object({ version: z.number().int().min(1), expected_revision: z.number().int().min(0), apply_to_instances: z.enum(["none", "open"]).default("none"), removed_work: z.enum(["keep", "skip"]).optional() }).strict().parse(request.body ?? {});
    const templateId = param(request, "templateId");
    const restored = await (await import("./pipeline-history.js")).restorePipeline(orgId, ctx.userId, templateId, body.version, body.expected_revision);
    if (body.apply_to_instances !== "open") return restored;
    const { updateScopeInstances } = await import("../scopes/instances.js");
    const { withChangeSource } = await import("../history/source.js");
    const instances = await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "crm_pipeline_restore" }, () =>
      updateScopeInstances(orgId, "default", templateId, { mode: "apply", removed_work: body.removed_work, actor_user_id: ctx.userId }));
    return { ...restored, instances };
  });
  const configKind = (request: unknown) => z.enum(["routing", "sources", "rules"]).parse(param(request as never, "kind"));
  app.get("/organizations/:orgId/config/:kind/versions", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    return { ok: true, ...(await (await import("./pipeline-history.js")).configVersions(orgId, configKind(request))) };
  });
  app.post("/organizations/:orgId/config/:kind/restore", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    const body = z.object({ version: z.number().int().min(1), expected_version: z.number().int().min(0) }).strict().parse(request.body ?? {});
    const { restoreConfigVersion } = await import("../work/config-versions.js");
    const { withChangeSource } = await import("../history/source.js");
    return { ok: true, ...(await withChangeSource({ kind: "person", user_id: ctx.userId, tool: "crm_config_restore" }, () => restoreConfigVersion(orgId, configKind(request), body.version, body.expected_version))) };
  });

  // ---- Results (worklists) ----
  app.post("/organizations/:orgId/results", async (request, reply) => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_projects", capability: "crm.views" });
    reply.code(201);
    return { ok: true, result: await recordResult(ctx, request.body) };
  });
  app.get("/organizations/:orgId/projects/:projectId/results", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "view_projects", capability: "crm.views" });
    return { ok: true, results: await projectResults(orgId, param(request, "projectId")) };
  });

  // ---- What automation did and will do (crm/automation-activity.ts) ----
  app.get("/organizations/:orgId/projects/:projectId/automation", async request => {
    const orgId = param(request, "orgId"), projectId = param(request, "projectId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "view_projects", capability: "crm.views" });
    const project = await readDocument(orgId, "projects", projectId).catch(() => null);
    if (!project || !rowAccess(ctx).project({ ...object(project.data), id: project.id })) throw notFound("project_not_found", "That project was not found.");
    return { ok: true, automation: await leadAutomationActivity(orgId, projectId) };
  });
  app.get("/organizations/:orgId/automation-totals", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "view_projects", capability: "crm.views" });
    const query = z.object({ from: z.string().datetime().optional(), to: z.string().datetime().optional(), template_id: z.string().max(180).optional(), stage_id: z.string().max(180).optional() }).parse(request.query || {});
    return { ok: true, ...(await automationTotals(orgId, { ...query, visible: await visibleProjects(ctx, orgId) })) };
  });

  // ---- Sources and spend ----
  app.get("/organizations/:orgId/sources", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.sources" });
    const catalog = await readSourceCatalog(orgId);
    return { ok: true, sources: withPaths(catalog.sources), channels: ["web", "phone", "referral", "canvass", "event", "aggregator", "paid", "email", "walk_in", "other"] };
  });
  // ---- A source's routing as one automation (crm/source-routing.ts) ----
  app.get("/organizations/:orgId/sources/:sourceId/routing", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.sources" });
    return { ok: true, routing: await (await import("./source-routing.js")).readSourceRouting(orgId, param(request, "sourceId")) };
  });
  app.get("/organizations/:orgId/sources/:sourceId/fields", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.sources" });
    return { ok: true, ...(await (await import("./source-routing.js")).sourceFields(orgId, param(request, "sourceId"))) };
  });
  app.put("/organizations/:orgId/sources/:sourceId/routing", async (request, reply) => {
    const orgId = param(request, "orgId");
    // The permission that edits intake routing (scopes/api.ts).
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.sources" });
    try {
      return { ok: true, routing: await (await import("./source-routing.js")).saveSourceRouting(ctx, param(request, "sourceId"), request.body ?? {}) };
    } catch (error) {
      // Refusals the form acts on carry their details (the shared rule's id, every error, the current revision).
      const failure = error as { code?: string; message?: string; statusCode?: number; details?: JsonObject };
      if (!["routing_changed", "routing_rule_shared", "source_routing_invalid", "routing_split_any"].includes(String(failure.code))) throw error;
      const status = Number(failure.statusCode) || (failure.code === "source_routing_invalid" || failure.code === "routing_split_any" ? 400 : 409);
      return reply.code(status).send({ ok: false, statusCode: status, code: failure.code, message: failure.message, details: failure.details || {} });
    }
  });
  app.put("/organizations/:orgId/sources", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.sources" });
    // The person is recorded on the version history (work/config-versions.ts).
    const { withChangeSource } = await import("../history/source.js");
    return { ok: true, sources: withPaths((await withChangeSource({ kind: "person", user_id: ctx.userId }, () => saveSourceCatalog(orgId, request.body))).sources) };
  });
  app.get("/organizations/:orgId/spend", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.source_spend" });
    const query = object(request.query);
    return { ok: true, spend: await listSpend(orgId, { from: text(query.from), to: text(query.to) }) };
  });
  app.put("/organizations/:orgId/spend/:spendId", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.source_spend" });
    return { ok: true, spend: await saveSpend(orgId, ctx.userId, param(request, "spendId") === "new" ? "" : param(request, "spendId"), request.body) };
  });
  app.delete("/organizations/:orgId/spend/:spendId", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.source_spend" });
    return { ok: true, ...(await deleteSpend(orgId, param(request, "spendId"))) };
  });

  // ---- Funnel ----
  app.get("/organizations/:orgId/funnel", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.funnel" });
    return { ok: true, funnel: await readFunnel(orgId) };
  });
  app.put("/organizations/:orgId/funnel", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.funnel" });
    return { ok: true, funnel: await saveFunnel(orgId, request.body) };
  });
  app.get("/organizations/:orgId/funnel/report", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "view_projects", capability: "crm.funnel" });
    const query = z.object({
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      group: z.enum(["source", "source_kind", "scope", "branch", "month", "setter", "rep", "owner", "none"]).default("source"),
      owner_field: z.string().trim().max(200).optional()
    }).parse(object(request.query));
    const funnel = await readFunnel(orgId);
    const src = await crmSources(orgId);
    const milestones = await projectMilestones(orgId, funnel);
    const rows = (await collectionFor(ctx, orgId, "opportunities", { withMilestones: false })).rows;
    const report = await funnelReport(orgId, rows, milestones, funnel, { from: query.from, to: query.to, group: query.group as FunnelGroup, owner_field: query.owner_field }, src.people);
    const spendVisible = await can(ctx, "crm.source_spend").catch(() => false) && hasPermission(ctx, "manage_company_settings");
    if (!spendVisible) {
      const strip = (g: JsonObject) => ({ ...g, spend_cents: null, milestones: (g.milestones as JsonObject[]).map(m => ({ ...m, cost_cents: null })) });
      return { ok: true, ...report, groups: report.groups.map(strip), totals: report.totals ? strip(report.totals) : null, spend_cents: null };
    }
    return { ok: true, ...report };
  });

  // ---- Rescission ----
  app.get("/organizations/:orgId/rescission", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, capability: "crm.rescission" });
    return { ok: true, rescission: await readRescission(orgId) };
  });
  app.put("/organizations/:orgId/rescission", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.rescission" });
    return { ok: true, rescission: await saveRescission(orgId, request.body) };
  });
  // ---- Presets: an industry pack and a team size ----
  app.get("/organizations/:orgId/presets", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    const employees = Number(object(request.query).employees || 0);
    return { ok: true, packs: Object.entries(INDUSTRY_PACKS).map(([id, pack]) => ({ id, ...pack })), ...(employees ? { tier: sizeTier(employees) } : {}) };
  });
  // ---- Lead routing and scoring: settings that generate organization rules running sandbox programs ----
  app.get("/organizations/:orgId/routing", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    return { ok: true, routing: await readRouting(orgId), presets: { routing_source: ROUTING_PROGRAM.trim(), scoring_source: SCORING_PROGRAM.trim() }, fields: ROUTING_FIELDS.map(f => ({ path: f.path, label: f.label, type: f.type })) };
  });
  app.put("/organizations/:orgId/routing", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    return { ok: true, routing: await saveRouting(orgId, request.body, ctx.userId) };
  });

  // ---- Contact automations: settings that generate organization rules on contact events and dates ----
  app.get("/organizations/:orgId/contact-rules", async request => {
    const orgId = param(request, "orgId");
    await requirePlatformAuth(request, { app: CRM_APP, orgId, permission: "manage_company_settings", capability: "crm.views" });
    const [settings, roles, defs, contacts] = await Promise.all([
      readContactRules(orgId),
      (await import("../workforce/access.js")).listAccessRoles(orgId).catch(() => []),
      (await import("../custom_fields/records.js")).definitions(orgId, "default", "contact").catch(() => []),
      collectionFor(null, orgId, "contacts").catch(() => null)
    ]);
    // What a rule's conditions can read about the contact, in the CRM's field shape.
    const kindOf = (type: string) => ["date", "datetime"].includes(type) ? "date" : type === "boolean" ? "bool" : ["integer", "number", "money"].includes(type) ? "number" : ["select", "multi_select"].includes(type) ? (type === "select" ? "select" : "multi") : ["text", "textarea", "email", "phone", "url"].includes(type) ? "text" : "";
    const tagOptions = (contacts?.fields || []).find((f: JsonObject) => f.key === "tags")?.options || [];
    const custom = (defs as JsonObject[]).filter(f => !f.inferred && kindOf(String(f.type || "")) && f.enabled !== false)
      .map(f => ({ key: `contact.cf.${String(f.path || f.key)}`, label: String(f.label || f.path), type: kindOf(String(f.type)), group: "fields", ...(Array.isArray(f.options) && f.options.length ? { options: (f.options as unknown[]).map(o => typeof o === "object" && o ? { value: String((o as JsonObject).value ?? (o as JsonObject).id ?? ""), label: String((o as JsonObject).label ?? (o as JsonObject).value ?? "") } : { value: String(o), label: String(o) }) } : {}) }));
    const fields = [
      { key: "contact.name", label: "Name", type: "text" }, { key: "contact.first_name", label: "First name", type: "text" },
      { key: "contact.email", label: "Email", type: "text" }, { key: "contact.phone", label: "Phone", type: "text" },
      { key: "contact.address", label: "Address", type: "text" }, { key: "contact.company", label: "Company", type: "text" },
      { key: "contact.kind", label: "Kind", type: "select", options: [{ value: "human", label: "Person" }, { value: "org", label: "Company" }] },
      { key: "contact.tags", label: "Tags", type: "multi", options: tagOptions }, { key: "contact.birthday", label: "Birthday", type: "date" },
      ...custom
    ];
    return { ok: true, contact_rules: settings, fields,
      date_fields: [{ key: "birthday", label: "Birthday" }, ...custom.filter(f => f.type === "date").map(f => ({ key: f.key.slice("contact.".length), label: f.label }))],
      roles: (roles as JsonObject[]).map(r => ({ id: String(r.id), label: String(r.name || r.label || r.id) })),
      tags: tagOptions };
  });
  app.put("/organizations/:orgId/contact-rules", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    return { ok: true, contact_rules: await saveContactRules(orgId, request.body, ctx.userId) };
  });

  app.post("/organizations/:orgId/presets/apply", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_company_settings", capability: "crm.views" });
    const body = object(request.body);
    if (!isIndustryPack(body.industry)) throw badRequest("crm_preset_unknown", "Choose one of the industry presets.");
    return { ok: true, applied: await applyCrmPreset(orgId, { industry: body.industry, employees: Number(body.employees || 1), capabilities: body.capabilities === true, authorUserId: ctx.userId }) };
  });

  app.post("/organizations/:orgId/projects/:projectId/cancel-sale", async request => {
    const orgId = param(request, "orgId");
    const ctx = await requirePlatformAuth(request, { app: CRM_APP, orgId, csrf: true, permission: "manage_projects", capability: "crm.rescission" });
    const reason = typeof (request.body as JsonObject | null)?.reason === "string" ? String((request.body as JsonObject).reason).slice(0, 500) : "";
    return { ok: true, ...(await cancelSaleInWindow(orgId, param(request, "projectId"), { reason, actor_user_id: ctx.userId })) };
  });
}
