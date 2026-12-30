import { randomUUID } from "node:crypto";
import { libraryEntries } from "../config-library/library.js";
import { REQUEST_STATUS, type RequestStatusDefault } from "../config-library/kinds/request_status.js";
import { REQUEST_TYPE } from "../config-library/kinds/request_type.js";
import { badRequest, conflict, notFound } from "../platform/errors.js";
import type { SqlStore } from "../platform/sql_store.js";
import { productRequestStore } from "./storage.js";

/**
 * What FirstMate staff do with requests (docs/architecture/product-requests.md): read them across every organization
 * as topics with counts, name and move a topic, merge topics that mean the same thing and take one request out again.
 * Every change is an event with who made it. Counts are always counted from the requests, never stored.
 */
type Obj = Record<string, unknown>;
const text = (value: unknown) => String(value ?? "").trim();
const num = (value: unknown) => Number(value ?? 0) || 0;
const TRIAGE_LOCK = "product-request-topics";

export type RequestStatus = RequestStatusDefault & { id: string };
export function requestStatuses(): RequestStatus[] {
  return libraryEntries<RequestStatusDefault>(REQUEST_STATUS).map((entry) => ({ id: entry.id, ...entry.data }))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}
export const firstStatus = () => requestStatuses()[0]?.id || "new";

export type RequestFilters = {
  /** Every word must appear in the topic's title, a request's words, or the name of who sent it. */
  q?: string;
  type?: string[]; status?: string[]; source?: string[]; organization_id?: string[];
  /** ISO instants: `from` included, `to` not. */
  from?: string; to?: string;
};
export const TOPIC_SORTS = ["organizations", "latest", "oldest"] as const;
export type TopicSort = (typeof TOPIC_SORTS)[number];

/** Search stays on the whole topic, so finding one request by its words still counts everyone who asked for it. */
function where(filters: RequestFilters) {
  const parts = ["t.merged_into=''"], values: string[] = [];
  const among = (column: string, list?: string[]) => {
    if (!list?.length) return;
    parts.push(`${column} IN (${list.map(() => "?").join(",")})`); values.push(...list);
  };
  among("t.type", filters.type); among("t.status", filters.status); among("r.source", filters.source); among("r.organization_id", filters.organization_id);
  if (filters.from) { parts.push("r.created_at>=?"); values.push(filters.from); }
  if (filters.to) { parts.push("r.created_at<?"); values.push(filters.to); }
  for (const word of text(filters.q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
    const like = `%${word.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
    parts.push(`(LOWER(t.title) LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM product_requests s WHERE s.topic_id=t.id AND (LOWER(s.body) LIKE ? ESCAPE '\\' OR LOWER(s.organization_name) LIKE ? ESCAPE '\\' OR LOWER(s.user_name) LIKE ? ESCAPE '\\' OR LOWER(s.user_email) LIKE ? ESCAPE '\\')))`);
    values.push(like, like, like, like, like);
  }
  return { sql: parts.join(" AND "), values };
}
const COUNTS = `COUNT(r.id) AS requests, COUNT(DISTINCT r.organization_id) AS organizations, COUNT(DISTINCT r.organization_id || ':' || r.user_id) AS people`;
const JOIN = "FROM product_requests r JOIN product_request_topics t ON t.id=r.topic_id";

export type TopicRow = {
  id: string; title: string; type: string; status: string; note: string; revision: number;
  requests: number; organizations: number; people: number; first_at: string; latest_at: string; updated_at: string; updated_by: string;
};
const topicRow = (row: Obj): TopicRow => ({
  id: text(row.id), title: text(row.title), type: text(row.type), status: text(row.status), note: text(row.note), revision: num(row.revision),
  requests: num(row.requests), organizations: num(row.organizations), people: num(row.people),
  first_at: text(row.first_at), latest_at: text(row.latest_at), updated_at: text(row.updated_at), updated_by: text(row.updated_by)
});
const TOPIC_COLUMNS = "t.id, t.title, t.type, t.status, t.note, t.revision, t.updated_at, t.updated_by";

export async function listTopics(filters: RequestFilters, page: { sort: TopicSort; limit: number; offset: number }) {
  const db = productRequestStore(), { sql, values } = where(filters);
  const order = page.sort === "latest" ? "latest_at DESC" : page.sort === "oldest" ? "first_at ASC" : "organizations DESC, requests DESC, latest_at DESC";
  const [rows, totals] = await Promise.all([
    db.prepare(`SELECT ${TOPIC_COLUMNS}, ${COUNTS}, MIN(r.created_at) AS first_at, MAX(r.created_at) AS latest_at ${JOIN} WHERE ${sql}
      GROUP BY ${TOPIC_COLUMNS} ORDER BY ${order}, t.id LIMIT ? OFFSET ?`).all(...values, page.limit + 1, page.offset),
    db.prepare(`SELECT COUNT(DISTINCT t.id) AS topics, ${COUNTS} ${JOIN} WHERE ${sql}`).get(...values)
  ]);
  return {
    topics: rows.slice(0, page.limit).map(topicRow),
    totals: { topics: num(totals?.topics), requests: num(totals?.requests), organizations: num(totals?.organizations), people: num(totals?.people) },
    ...(rows.length > page.limit ? { next_offset: page.offset + page.limit } : {})
  };
}

const requestRow = (row: Obj) => ({
  id: text(row.id), topic_id: text(row.topic_id), type: text(row.type), text: text(row.body), source: text(row.source), sent_at: text(row.created_at),
  organization: { id: text(row.organization_id), name: text(row.organization_name) },
  person: { id: text(row.user_id), name: text(row.user_name), email: text(row.user_email) },
  context: JSON.parse(text(row.context_json) || "{}") as Obj,
  attachments: JSON.parse(text(row.attachments_json) || "[]") as Array<{ media_id: string; file_name: string; content_type: string; size_bytes: number }>,
  email_state: text(row.email_state)
});

export async function readTopic(id: string) {
  const db = productRequestStore();
  const found = await db.prepare("SELECT merged_into FROM product_request_topics WHERE id=?").get(id);
  if (!found) throw notFound("request_topic_not_found", "That request is not here.");
  // An old link to a merged topic opens what it became. Merging points every earlier one at the final topic.
  const topicId = text(found.merged_into) || id;
  const [row, requests, events] = await Promise.all([
    db.prepare(`SELECT ${TOPIC_COLUMNS}, ${COUNTS}, MIN(r.created_at) AS first_at, MAX(r.created_at) AS latest_at ${JOIN} WHERE t.id=? GROUP BY ${TOPIC_COLUMNS}`).get(topicId),
    db.prepare("SELECT * FROM product_requests WHERE topic_id=? ORDER BY created_at DESC, id DESC LIMIT 500").all(topicId),
    db.prepare("SELECT * FROM product_request_events WHERE topic_id=? ORDER BY created_at DESC, id DESC LIMIT 100").all(topicId)
  ]);
  if (!row) throw notFound("request_topic_not_found", "That request is not here.");
  return {
    topic: topicRow(row), requests: requests.map(requestRow),
    events: events.map((event) => ({ id: text(event.id), at: text(event.created_at), actor: text(event.actor), action: text(event.action), detail: JSON.parse(text(event.detail_json) || "{}") as Obj }))
  };
}

/** Every request, oldest first, for a program that indexes them. The cursor keeps working as new ones arrive. */
export async function listRequests(filters: RequestFilters, page: { limit: number; cursor?: string }) {
  const { sql, values } = where(filters);
  let after = "";
  if (page.cursor) {
    const [at, id] = Buffer.from(page.cursor, "base64url").toString("utf8").split("|");
    if (!at || !id) throw badRequest("cursor_invalid", "That cursor is not valid.");
    after = " AND (r.created_at>? OR (r.created_at=? AND r.id>?))"; values.push(at, at, id);
  }
  const rows = await productRequestStore().prepare(`SELECT r.*, t.title AS topic_title, t.status AS topic_status ${JOIN} WHERE ${sql}${after} ORDER BY r.created_at, r.id LIMIT ?`).all(...values, page.limit + 1);
  const requests = rows.slice(0, page.limit).map((row) => ({ ...requestRow(row), topic_title: text(row.topic_title), status: text(row.topic_status) }));
  const last = requests.at(-1);
  return { requests, ...(rows.length > page.limit && last ? { next_cursor: Buffer.from(`${last.sent_at}|${last.id}`).toString("base64url") } : {}) };
}

export async function readRequest(id: string) {
  const row = await productRequestStore().prepare("SELECT * FROM product_requests WHERE id=?").get(id);
  if (!row) throw notFound("request_not_found", "That request is not here.");
  return requestRow(row);
}

/** The organizations that have sent something, for the filter. */
export async function requestOrganizations() {
  const rows = await productRequestStore().prepare("SELECT organization_id, MAX(organization_name) AS name, COUNT(*) AS requests FROM product_requests GROUP BY organization_id ORDER BY requests DESC, name LIMIT 500").all();
  return rows.map((row) => ({ id: text(row.organization_id), name: text(row.name), requests: num(row.requests) }));
}

async function log(db: SqlStore, topicId: string, actor: string, action: string, detail: Obj, now: string) {
  await db.prepare("INSERT INTO product_request_events (id, created_at, topic_id, actor, action, detail_json) VALUES (?,?,?,?,?,?)")
    .run(`evt_${randomUUID().replace(/-/g, "")}`, now, topicId, actor, action, JSON.stringify(detail));
}
async function openTopic(db: SqlStore, id: string) {
  const row = await db.prepare("SELECT * FROM product_request_topics WHERE id=? AND merged_into=''").get(id);
  if (!row) throw notFound("request_topic_not_found", "That request was merged or is not here.");
  return row;
}

export async function updateTopic(id: string, patch: { title?: string; status?: string; type?: string; note?: string; expected_revision?: number }, actor: string) {
  if (patch.status !== undefined && !requestStatuses().some((status) => status.id === patch.status)) throw badRequest("request_status_unknown", `status is one of ${requestStatuses().map((status) => status.id).join(", ")}.`);
  if (patch.type !== undefined && !libraryEntries(REQUEST_TYPE).some((entry) => entry.id === patch.type)) throw badRequest("request_type_unknown", "That type is not in the config library.");
  await productRequestStore().transaction(async (db) => {
    const row = await openTopic(db, id);
    if (patch.expected_revision !== undefined && patch.expected_revision !== num(row.revision)) throw conflict("request_topic_changed", "Someone else changed this just now.");
    const changed = (["title", "status", "type", "note"] as const).filter((key) => patch[key] !== undefined && patch[key] !== text(row[key]));
    if (!changed.length) return;
    const now = new Date().toISOString();
    await db.prepare(`UPDATE product_request_topics SET ${changed.map((key) => `${key}=?`).join(", ")}, revision=revision+1, updated_at=?, updated_by=? WHERE id=?`)
      .run(...changed.map((key) => patch[key]!), now, actor, id);
    for (const key of changed) await log(db, id, actor, key, { from: text(row[key]), to: patch[key] }, now);
  }, TRIAGE_LOCK);
  return await readTopic(id);
}

/** `from` topics' requests become this topic's. The topic keeps its own title and status. */
export async function mergeTopics(id: string, from: string[], actor: string) {
  const others = [...new Set(from)].filter((other) => other !== id);
  if (!others.length) throw badRequest("merge_needs_another", "Choose at least one other request to merge.");
  await productRequestStore().transaction(async (db) => {
    await openTopic(db, id);
    const now = new Date().toISOString();
    for (const other of others) {
      const row = await openTopic(db, other);
      const moved = await db.prepare("SELECT id FROM product_requests WHERE topic_id=?").all(other);
      await db.prepare("UPDATE product_requests SET topic_id=? WHERE topic_id=?").run(id, other);
      await db.prepare("UPDATE product_request_topics SET merged_into=?, revision=revision+1, updated_at=?, updated_by=? WHERE id=? OR merged_into=?").run(id, now, actor, other, other);
      await log(db, id, actor, "merge", { topic_id: other, title: text(row.title), status: text(row.status), type: text(row.type), requests: moved.map((entry) => text(entry.id)) }, now);
    }
    await db.prepare("UPDATE product_request_topics SET revision=revision+1, updated_at=?, updated_by=? WHERE id=?").run(now, actor, id);
  }, TRIAGE_LOCK);
  return await readTopic(id);
}

/** Puts back the last merge of `mergedId` into this topic: the same requests, under the title and status it had. */
export async function undoMerge(id: string, mergedId: string, actor: string) {
  await productRequestStore().transaction(async (db) => {
    await openTopic(db, id);
    const events = await db.prepare("SELECT * FROM product_request_events WHERE topic_id=? AND action='merge' ORDER BY created_at DESC, id DESC").all(id);
    const detail = events.map((event) => JSON.parse(text(event.detail_json)) as Obj).find((entry) => entry.topic_id === mergedId);
    const topic = await db.prepare("SELECT * FROM product_request_topics WHERE id=? AND merged_into=?").get(mergedId, id);
    if (!detail || !topic) throw notFound("merge_not_found", "That merge is not here any more.");
    const requests = (Array.isArray(detail.requests) ? detail.requests : []).map(text);
    const now = new Date().toISOString();
    const marks = requests.map(() => "?").join(",");
    const back = requests.length ? (await db.prepare(`UPDATE product_requests SET topic_id=? WHERE topic_id=? AND id IN (${marks})`).run(mergedId, id, ...requests)).changes : 0;
    if (!back) throw notFound("merge_not_found", "Its requests are no longer here.");
    const left = await db.prepare("SELECT COUNT(*) AS n FROM product_requests WHERE topic_id=?").get(id);
    if (!num(left?.n)) throw conflict("topic_would_be_empty", "Nothing would be left here. Rename this one instead.");
    await db.prepare("UPDATE product_request_topics SET merged_into='', revision=revision+1, updated_at=?, updated_by=? WHERE id=?").run(now, actor, mergedId);
    await db.prepare("UPDATE product_request_topics SET revision=revision+1, updated_at=?, updated_by=? WHERE id=?").run(now, actor, id);
    await log(db, id, actor, "unmerge", { topic_id: mergedId, title: text(topic.title) }, now);
  }, TRIAGE_LOCK);
  return await readTopic(id);
}

/** Takes one request out into a topic of its own (it was merged by mistake, or asks for something else too). */
export async function splitRequest(requestId: string, title: string, actor: string) {
  const topicId = `top_${randomUUID().replace(/-/g, "")}`;
  await productRequestStore().transaction(async (db) => {
    const row = await db.prepare("SELECT * FROM product_requests WHERE id=?").get(requestId);
    if (!row) throw notFound("request_not_found", "That request is not here.");
    const old = text(row.topic_id);
    const count = await db.prepare("SELECT COUNT(*) AS n FROM product_requests WHERE topic_id=?").get(old);
    if (num(count?.n) < 2) throw conflict("request_already_alone", "This request is already on its own.");
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO product_request_topics (id, title, type, status, created_at, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)")
      .run(topicId, title.slice(0, 160), text(row.type), firstStatus(), now, now, actor);
    await db.prepare("UPDATE product_requests SET topic_id=? WHERE id=?").run(topicId, requestId);
    await db.prepare("UPDATE product_request_topics SET revision=revision+1, updated_at=?, updated_by=? WHERE id=?").run(now, actor, old);
    await log(db, old, actor, "split", { request_id: requestId, topic_id: topicId }, now);
    await log(db, topicId, actor, "split_from", { request_id: requestId, topic_id: old }, now);
  }, TRIAGE_LOCK);
  return await readTopic(topicId);
}
