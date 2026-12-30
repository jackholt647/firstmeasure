import { hasPermission } from "../../platform/auth.js";
import type { JsonObject } from "../../platform/storage.js";
import { feedPermission, resolveFeedSource } from "../../channels/feed.js";
import { canViewFeedActivity } from "../../channels/feed-permissions.js";
import { feedEventPresentation } from "../../channels/feed-presentation.js";
import { userDirectory } from "../../channels/service.js";
import { listWorkEventDefinitions, workEventDefinition } from "../../work/events.js";
import { pageActivityRecords } from "../../work/storage.js";
import type { CrmField, CrmRow } from "../records.js";
import type { ViewKind } from "./contracts.js";
import { kindProjectIds, kindProjects } from "./projects.js";
import { cursorOf, fillPage, kindMatcher, kindRules, readCursor, viewerOf } from "./rules.js";

// Activity (docs/architecture/feed-views.md, "Activity"): what happened, newest first, from the work event ledger. The
// same thing done again and again by one person on one project is one line (`count`), so a page is things that happened,
// not rows of a log.

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();
const PAGE = 40, MOST = 100;
/** Repeats this far apart are still one line. */
const FOLD_WITHIN = 6 * 3_600_000;

/** The one-tap filters, by the event catalog's own groups. */
export const ACTIVITY_CATEGORIES: Record<string, { label: string; groups: string[] }> = {
  money: { label: "Money", groups: ["payments", "expenses", "payroll"] },
  documents: { label: "Documents", groups: ["documents", "signatures"] },
  schedule: { label: "Schedule", groups: ["scheduling", "field_work"] },
  work: { label: "Work", groups: ["scopes", "tasks", "checklists", "materials", "measurements", "projects", "leads", "files", "notes"] }
};
const categoryOf = (type: string) => { const group = workEventDefinition(type).notification.group; return Object.keys(ACTIVITY_CATEGORIES).find(id => ACTIVITY_CATEGORIES[id]!.groups.includes(group)) || "other"; };
const typesOf = (categories: string[]) => listWorkEventDefinitions().map(event => event.name).filter(type => categories.includes(categoryOf(type)));
/** The payload keys a line may show. Anything else in an event stays on the server. */
const SHOWN = ["amount_cents", "total_cents", "title", "name", "document_title", "document_type", "invoice_number", "file_name", "rating", "start_at", "stage_title", "to_stage_title", "contact_name"];

const FIELDS: CrmField[] = [
  { key: "at", label: "When", type: "date", column: true, sortable: true },
  { key: "category", label: "About", type: "select", column: true, options: [...Object.entries(ACTIVITY_CATEGORIES).map(([value, { label }]) => ({ value, label })), { value: "other", label: "Other" }] },
  { key: "actor_id", label: "Who", type: "user", column: true },
  { key: "project_title", label: "Project", type: "text", column: true },
  { key: "type", label: "What", type: "text" }
];

export const activityKind: ViewKind = {
  id: "activity", order: 80, many: { label: "Activity", term: "feed.activity" }, one: { label: "Activity" }, icon: "fa-bolt",
  home: { app: "portal.photos_feed", capability: "platform.photos_feed" },
  offered: ctx => feedPermission(ctx, "view_feed") && canViewFeedActivity(ctx) && hasPermission(ctx, "view_projects"),
  layouts: ["list"], usual_layouts: ["list"], own_layouts: [{ id: "list", label: "List", icon: "fa-list" }], client: "view-kinds/activity.js",
  start: { sort: [{ key: "at", dir: "desc" }], segments: Object.entries(ACTIVITY_CATEGORIES).map(([id, { label }]) => ({ id, name: label, filter: { match: "all", rules: [{ field: "category", operator: "in", value: [id] }] } })) },
  group_by: "", quick: ["actor_id", "at"], opens: "own",
  about: "What happened, newest first: work done, documents signed, money received, appointments. Repeats of one thing by one person on one project are one row with a count.",
  fields: async from => {
    const people = [...(await userDirectory(from.orgId)).values()].map(user => ({ value: user.id, label: user.name }));
    return { fields: FIELDS.map(field => field.key === "actor_id" ? { ...field, options: people } : field), labels: {} };
  },
  async page(from, input) {
    const ctx = viewerOf(from), rules = kindRules(input), scope = from.scope || {};
    const limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE));
    const [projects, { ids, only }, directory] = await Promise.all([kindProjects(ctx), kindProjectIds(ctx, scope), userDirectory(ctx.orgId)]);
    const matches = kindMatcher(FIELDS, input, ctx), categories = rules.oneOf("category"), needle = str(input.search || input.definition.search).toLowerCase();
    const types = rules.oneOf("type") || (categories?.length && !categories.includes("other") ? typesOf(categories) : undefined);
    const query = { types, actors: rules.oneOf("actor_id"), project_ids: ids && (only || ids.length <= 500) ? ids : null, only_projects: only, ...rules.between("at") };
    const lines: CrmRow[] = [], open = new Map<string, CrmRow>();
    let after = readCursor(input.cursor), last = str(input.cursor);
    // Lines, not events: read on until the page has its lines, folding repeats into the line they belong to.
    for (let round = 0; round < 6 && lines.length < limit; round++) {
      const batch = await fillPage<JsonObject, CrmRow>({
        limit: Math.min(200, (limit - lines.length) * 3), after,
        read: (since, size) => pageActivityRecords(ctx.orgId, { ...query, after: since, limit: size }),
        key: event => ({ at: str(event.created_at), id: str(event.id) }),
        async keep(event) {
          const projectId = str(event.project_id), type = str(event.type), project = projects.get(projectId);
          if (projectId && !project) return null;
          try { await resolveFeedSource(ctx, { kind: "activity", id: str(event.id), project_id: projectId }, event); } catch { return null; }
          const payload = obj(event.payload), said = await feedEventPresentation(ctx, event) as JsonObject;
          const actor = str(event.actor_user_id) || str(obj(event.context).actor_user_id);
          const row: CrmRow = {
            id: str(event.id), at: str(event.created_at), type, category: categoryOf(type), group: str(said.group), description: str(said.description),
            actor_id: actor, actor_name: directory.get(actor)?.name || "", project_id: projectId, project_title: project?.title || "",
            subject: str(said.node_title) || str(said.scope_title) || str(payload.document_title) || str(payload.title), scope_title: str(said.scope_title),
            document_id: str(payload.document_id), media_id: str(payload.media_id), invoice_id: str(payload.invoice_id), contact_id: str(payload.contact_id),
            detail: Object.fromEntries(SHOWN.filter(key => payload[key] !== undefined && typeof payload[key] !== "object").map(key => [key, payload[key]]))
          };
          if (needle && ![row.project_title, row.actor_name, row.subject, row.description, type.replace(/[._]/g, " ")].join(" ").toLowerCase().includes(needle)) return null;
          return matches(row) ? row : null;
        }
      });
      for (const row of batch.items) {
        const fold = [row.type, row.actor_id, row.project_id].join("|"), line = open.get(fold);
        if (line && Date.parse(str(line.at)) - Date.parse(str(row.at)) <= FOLD_WITHIN) { (line.items as JsonObject[]).push(row); line.count = Number(line.count) + 1; line.first_at = row.at; }
        // The page is full: the next one starts after the last event that is in a line of this one.
        else if (lines.length >= limit) return { rows: lines, next: last, total: null };
        else { const made: CrmRow = { ...row, fold, count: 1, first_at: row.at, items: [row] }; open.set(fold, made); lines.push(made); }
        last = cursorOf(str(row.at), row.id);
      }
      last = batch.next;
      if (!last) break;
      after = readCursor(last);
    }
    return { rows: lines, next: last, total: null };
  }
};
