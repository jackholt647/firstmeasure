import { hasPermission, type PlatformAuthContext } from "../../platform/auth.js";
import { withDirectUrls } from "../../platform/media_direct.js";
import { readDocuments, readMediaMetadata, rememberListedDocuments, rememberMedia, withStorageReadSnapshot, type JsonObject } from "../../platform/storage.js";
import { feedPermission, resolveFeedSource } from "../../channels/feed.js";
import { canViewFeedActivity } from "../../channels/feed-permissions.js";
import { feedEventPresentation, readFeedPresentations } from "../../channels/feed-presentation.js";
import { readableNotes, userDirectory } from "../../channels/service.js";
import { pageActivityRecords } from "../../work/storage.js";
import type { CrmField, CrmRow } from "../records.js";
import { ACTIVITY_CATEGORIES, activityTypes, categoryOf, detailOf, doneBy, foldOf, saysNothing, seesAmounts, seesType, shortTitle } from "./activity-events.js";
import type { ViewKind } from "./contracts.js";
import { kindProjectIds, kindProjects, seesMostProjects, type KindProject } from "./projects.js";
import { cursorOf, fillPage, kindMatcher, kindRules, readCursor, viewerOf } from "./rules.js";

// Activity (docs/architecture/feed-views.md, "Activity"): what happened, newest first, from the work event ledger. Events
// that only repeat another are left out and the same thing done again and again is one line (`count`), both by the rules
// in activity-events.ts, so a page is things that happened, not rows of a log.

const obj = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
const str = (value: unknown) => String(value ?? "").trim();
const PAGE = 40, MOST = 100, PICTURES = 6;

const FIELDS: CrmField[] = [
  { key: "at", label: "When", type: "date", column: true, sortable: true },
  { key: "category", label: "About", type: "select", column: true, options: [...Object.entries(ACTIVITY_CATEGORIES).map(([value, { label }]) => ({ value, label })), { value: "other", label: "Other" }] },
  { key: "actor_id", label: "Who", type: "user", column: true },
  { key: "project_title", label: "Project", type: "text", column: true },
  { key: "type", label: "What", type: "select" }
];

/** What a signed document came to. It never changes once signed, and working it out prices the whole document, so it is kept. */
const totals = new Map<string, Promise<number>>();
function signedTotal(orgId: string, document: JsonObject) {
  const key = [orgId, document.id, document.revision, document.updated_at].map(str).join("|"), known = totals.get(key); if (known) return known;
  const total = import("../../documents/account.js").then(account => account.agreementTotalCents(orgId, document)).catch(() => { totals.delete(key); return 0; });
  if (totals.size >= 2000) totals.delete(totals.keys().next().value!);
  totals.set(key, total);
  return total;
}
/** What many events name, read together: each is then checked and written one by one from what was read here. An id that
 *  cannot be read this way is simply read on its own. */
async function readTogether(ctx: PlatformAuthContext, events: JsonObject[]) {
  const named = (key: string) => [...new Set(events.map(event => str(obj(event.payload)[key])).filter(id => /^[\w-]+$/.test(id)))], documents = named("document_id"), media = named("media_id");
  await Promise.all([
    readFeedPresentations(ctx, events),
    documents.length ? readDocuments(ctx.orgId, "documents", documents).then(found => rememberListedDocuments(ctx.orgId, "documents", found.flatMap(document => document ? [document] : []))).catch(() => null) : null,
    rememberMedia(ctx.orgId, media).catch(() => null)
  ]);
  return events;
}
/** A line about a document names it; a signed one says who signed and, with the permission, for how much. */
async function documentFacts(ctx: PlatformAuthContext, row: CrmRow, project: KindProject | undefined) {
  const { readDocumentInstance } = await import("../../documents/storage.js");
  const document = obj(await readDocumentInstance(ctx.orgId, str(row.document_id)).catch(() => null)); if (!document.id) return {};
  const facts: JsonObject = { document_title: shortTitle(str(document.title), project), document_type: str(document.document_type), template_id: str(document.template_id) };
  if (row.type !== "document.signed") return { ...facts, sent_at: str(obj(document.delivery).sent_at) };
  facts.signer_name = Object.values(obj(document.outputs)).map(output => str(obj(output).signer_name)).find(Boolean) || "";
  if (seesAmounts(ctx)) facts.total_cents = await signedTotal(ctx.orgId, document);
  return facts;
}
/** What a line's small pictures need: the first few photos and videos of it. */
async function pictures(ctx: PlatformAuthContext, line: CrmRow) {
  const ids = [...new Set((line.items as JsonObject[]).filter(item => /^(image|video)\//.test(str(item.content_type)) || !str(item.content_type)).map(item => str(item.media_id)).filter(Boolean))].slice(0, PICTURES);
  const records = await Promise.all(ids.map(id => readMediaMetadata(ctx.orgId, id).catch(() => null)));
  return records.map(obj).filter(record => /^(image|video)\//.test(str(record.content_type)) && !record.deleted_at && !record.trashed_at).map(record => {
    const signed = obj(withDirectUrls(ctx.orgId, record, ctx));
    return { id: str(record.id), media_id: str(record.id), content_type: str(record.content_type), width: Number(record.width) || 0, height: Number(record.height) || 0, ...(signed.direct_urls ? { direct_urls: signed.direct_urls, direct_urls_until: signed.direct_urls_until } : {}) };
  });
}
/** The small picture of a signed document: its template's (documents/thumbnails.ts), when there is one. */
async function signedPictures(ctx: PlatformAuthContext, lines: CrmRow[]) {
  const signed = lines.filter(line => line.type === "document.signed" && line.template_id); if (!signed.length) return;
  const [{ readDocumentTemplate }, { withThumbnails }] = await Promise.all([import("../../documents/storage.js"), import("../../documents/thumbnails.js")]);
  const templates = await Promise.all([...new Set(signed.map(line => str(line.template_id)))].map(id => readDocumentTemplate(ctx.orgId, id).catch(() => null)));
  const pictures = new Map((await withThumbnails(ctx.orgId, "template", templates.filter(Boolean) as JsonObject[]).catch(() => [])).map(row => [str(row.id), row.thumbnail]));
  for (const line of signed) { const picture = obj(pictures.get(str(line.template_id))); if (picture.key) line.picture = `/v1/documents/organizations/${encodeURIComponent(ctx.orgId)}/thumbnails/template/${encodeURIComponent(str(line.template_id))}?v=${encodeURIComponent(str(picture.key))}`; }
}
const NOTES = new Set(["project.note.created", "project.note.shared"]);
/** What a note says, for whoever may read the note itself: its audience is the note's, not the project's. */
async function noteWords(ctx: PlatformAuthContext, lines: CrmRow[]) {
  const notes = lines.filter(line => NOTES.has(str(line.type))).flatMap(line => [line, ...(line.items as CrmRow[])]).filter(row => row.message_id); if (!notes.length) return;
  const words = await readableNotes(ctx, [...new Set(notes.map(row => str(row.message_id)))]).catch(() => new Map<string, string>());
  for (const row of notes) { const said = words.get(str(row.message_id)); if (said) row.words = said; }
}
/** The parts of a line are sent without what is empty: there can be many. */
const part = (row: CrmRow) => Object.fromEntries(Object.entries(row).filter(([key, value]) => key !== "description" && value !== "" && value !== 0 && value !== undefined)) as CrmRow;

export const activityKind: ViewKind = {
  id: "activity", order: 80, many: { label: "Activity", term: "feed.activity" }, one: { label: "Activity" }, icon: "fa-bolt",
  home: { app: "portal.photos_feed", capability: "platform.photos_feed" },
  offered: ctx => feedPermission(ctx, "view_feed") && canViewFeedActivity(ctx) && hasPermission(ctx, "view_projects"),
  layouts: ["list", "projects", "people"], usual_layouts: ["list", "projects", "people"], client: "view-kinds/activity.js",
  own_layouts: [{ id: "list", label: "List", icon: "fa-list" }, { id: "projects", label: "By project", icon: "fa-house" }, { id: "people", label: "By person", icon: "fa-user-group" }],
  start: { sort: [{ key: "at", dir: "desc" }], segments: Object.entries(ACTIVITY_CATEGORIES).map(([id, { label }]) => ({ id, name: label, filter: { match: "all", rules: [{ field: "category", operator: "in", value: [id] }] } })) },
  group_by: "", quick: ["actor_id", "type", "at"], opens: "own",
  about: "What happened, newest first: work done, documents signed, money received, appointments. Repeats of one thing by one person on one project are one row with a count. Steps that finish by themselves and events that only repeat another are not here. Layouts: list (by time), projects (what happened on each job), people (what each person did).",
  fields: async from => {
    const people = [...(await userDirectory(from.orgId)).values()].map(user => ({ value: user.id, label: user.name })), ctx = from.ctx;
    const types = activityTypes().filter(({ type }) => !ctx || seesType(ctx, type)), about = new Set(types.map(({ category }) => category));
    return { fields: FIELDS.map(field => field.key === "actor_id" ? { ...field, options: people } : field.key === "type" ? { ...field, options: types.map(({ type, label }) => ({ value: type, label })) }
      : field.key === "category" ? { ...field, options: field.options!.filter(option => about.has(option.value)) } : field), labels: {} };
  },
  page: (from, input) => withStorageReadSnapshot(async () => {
    const ctx = viewerOf(from), rules = kindRules(input), scope = from.scope || {}, amounts = seesAmounts(ctx);
    const limit = Math.min(MOST, Math.max(1, Number(input.limit) || PAGE));
    const [projects, { ids, only }, directory] = await Promise.all([kindProjects(ctx), kindProjectIds(ctx, scope), userDirectory(ctx.orgId)]);
    const matches = kindMatcher(FIELDS, input, ctx), categories = rules.oneOf("category"), wanted = rules.oneOf("type"), needle = str(input.search || input.definition.search).toLowerCase();
    const types = activityTypes().filter(({ type, category }) => seesType(ctx, type) && (!categories?.length || categories.includes(category)) && (!wanted?.length || wanted.includes(type))).map(({ type }) => type);
    const query = { types, actors: rules.oneOf("actor_id"), project_ids: ids && (only || ids.length <= 500 && !await seesMostProjects(ctx)) ? ids : null, only_projects: only, ...rules.between("at") };
    const lines: CrmRow[] = [], open = new Map<string, CrmRow>();
    const finish = async (next: string) => {
      await Promise.all(lines.map(async line => {
        const items = line.items as CrmRow[], media = items.some(item => item.media_id) ? await pictures(ctx, line) : [];
        if (media.length) line.media = media;
        // One line of several projects or several people names none of them.
        for (const key of ["project", "actor"]) if (items.some(item => str(item[`${key}_id`]) !== str(line[`${key}_id`]))) { line[`${key}s`] = new Set(items.map(item => str(item[`${key}_id`])).filter(Boolean)).size; Object.assign(line, key === "project" ? { project_id: "", project_title: "", customer_name: "" } : { actor_id: "", actor_name: "", actor_avatar: "" }); }
        line.items = items.map(part);
      }));
      await Promise.all([signedPictures(ctx, lines), noteWords(ctx, lines)]);
      return { rows: lines, next, total: null };
    };
    let after = readCursor(input.cursor), last = str(input.cursor);
    // Lines, not events: read on until the page has its lines, folding repeats into the line they belong to.
    for (let round = 0; round < 12 && lines.length < limit; round++) {
      const batch = await fillPage<JsonObject, CrmRow>({
        limit: Math.max(60, (limit - lines.length) * 2), after,
        read: async (since, size) => readTogether(ctx, await pageActivityRecords(ctx.orgId, { ...query, after: since, limit: size }) as JsonObject[]),
        key: event => ({ at: str(event.created_at), id: str(event.id) }),
        async keep(event) {
          const projectId = str(event.project_id), type = str(event.type), project = projects.get(projectId);
          if ((projectId && !project) || saysNothing(event)) return null;
          try { await resolveFeedSource(ctx, { kind: "activity", id: str(event.id), project_id: projectId }, event); } catch { return null; }
          const payload = obj(event.payload), said = await feedEventPresentation(ctx, event) as JsonObject;
          // Won or lost says how a sale ended.
          if (type === "work.plan.completed" && said.scope_kind === "sales") return null;
          const { by, id: actor } = doneBy(event, id => directory.has(id)), person = by === "person" ? directory.get(actor) : undefined;
          const row: CrmRow = {
            id: str(event.id), at: str(event.created_at), type, category: categoryOf(type), group: str(said.group), description: str(said.description),
            by, actor_id: actor, actor_name: person?.name || "", actor_avatar: person?.avatar || "", customer_name: project?.customer || "", project_id: projectId, project_title: project?.title || "",
            subject: str(said.node_title) || str(said.scope_title) || str(payload.document_title) || str(payload.title), scope_title: str(said.scope_title), node_kind: str(said.node_kind),
            document_id: str(payload.document_id), media_id: str(payload.media_id), content_type: str(payload.content_type), invoice_id: str(payload.invoice_id), payment_id: str(payload.payment_id), contact_id: str(payload.contact_id), message_id: NOTES.has(type) ? str(payload.message_id) : "", about_name: type === "organization.user.invited" ? directory.get(str(payload.user_id))?.name || "" : "", event_id: str(payload.event_id),
            document_type: str(payload.document_type), detail: detailOf(event, amounts)
          };
          const detail = row.detail as JsonObject; if (detail.title) detail.title = shortTitle(str(detail.title), project);
          if (row.document_id) {
            const { sent_at, ...facts } = await documentFacts(ctx, row, project) as JsonObject;
            // Made to be sent, and sent: "sent" is the line.
            if (type === "document.created" && sent_at && Date.parse(str(sent_at)) - Date.parse(row.at as string) < 6 * 3_600_000) return null;
            Object.assign(row, facts);
          }
          if (needle && ![row.project_title, row.actor_name, row.customer_name, row.subject, row.document_title, row.signer_name, row.description, ...Object.values(row.detail as JsonObject)].join(" ").toLowerCase().includes(needle)) return null;
          return matches(row) ? row : null;
        }
      });
      for (const row of batch.items) {
        const { key, within } = foldOf(row), line = open.get(key);
        if (line && Date.parse(str(line.at)) - Date.parse(str(row.at)) <= within) { (line.items as CrmRow[]).push(row); line.count = Number(line.count) + 1; line.first_at = row.at; }
        // The page is full: the next one starts after the last event that is in a line of this one.
        else if (lines.length >= limit) return finish(last);
        else { const made: CrmRow = { ...row, fold: key, fold_until: new Date(Date.parse(str(row.at)) - within).toISOString(), count: 1, first_at: row.at, items: [row] }; open.set(key, made); lines.push(made); }
        last = cursorOf(str(row.at), row.id);
      }
      last = batch.next;
      if (!last) break;
      after = readCursor(last);
    }
    return finish(last);
  })
};
