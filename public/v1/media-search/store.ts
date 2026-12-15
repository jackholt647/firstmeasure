/**
 * The photo search index (docs/architecture/media-search.md): one row per
 * media item of an organization, keyed like `platform_media` and deleted with
 * it. A photo is embedded once for its organization and carries its project as
 * a column, so searching one project is the same index filtered, and moving a
 * photo to another project changes that column without embedding it again.
 *
 * Rows also record what was decided for media that is not indexed (a logo, a
 * video: `skipped`) and photos that could not be embedded yet (`failed`, tried
 * again later), so the indexer looks at each version of each media item once.
 */
import { queryPostgres, withPostgresDirectClient, isFirstMeasurePostgresEnabled } from "../src/database/postgres.js";
import { MEDIA_EMBEDDING_DIMENSIONS } from "./embedder.js";

type JsonObject = Record<string, unknown>;

export type IndexStatus = "indexed" | "failed" | "skipped";

export type IndexEntry = {
  organization_id: string;
  media_id: string;
  project_id: string;
  model: string;
  source_key: string;
  status: IndexStatus;
  attempts: number;
  next_attempt_at: string | null;
  error: string;
  /** The `platform_media.updated_at` this entry was decided for; a later write makes it stale. */
  media_updated_at: string;
  /** Only when (re)embedded; absent keeps the stored vector. */
  embedding?: number[] | null;
};

export type IndexCandidate = {
  organization_id: string;
  id: string;
  document: JsonObject;
  updated_at: string;
  entry: Omit<IndexEntry, "embedding"> | null;
};

export type NearestMedia = { media_id: string; project_id: string; score: number; keywordMatch?: boolean };

export type MediaIndexStore = {
  /** False when vectors cannot be stored here (no PostgreSQL or no pgvector): search is unavailable. */
  ready(): Promise<boolean>;
  readState(): Promise<{ cursor: string; model: string }>;
  writeState(state: { cursor: string; model: string }): Promise<void>;
  /**
   * Media written after `since` (less a small overlap for writes that commit late) whose current version has no
   * entry for `model` yet, oldest first.
   */
  changedMedia(since: string, model: string, limit: number): Promise<IndexCandidate[]>;
  /** Failed entries whose retry time has come. */
  dueRetries(limit: number): Promise<IndexCandidate[]>;
  save(entries: IndexEntry[]): Promise<void>;
  /** The closest indexed photos of an organization (or one project), best first, cosine similarity 0..1. */
  nearest(orgId: string, model: string, vector: number[], options: { projectId?: string; limit: number; keyword?: string }): Promise<NearestMedia[]>;
  counts(orgId: string, model: string, projectId?: string): Promise<Record<IndexStatus, number>>;
};

export const EPOCH = "1970-01-01T00:00:00.000000Z";
/** Write times keep PostgreSQL's microseconds (a JavaScript Date would round them and see every row as changed). */
const EXACT = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
/** A write's updated_at is its transaction's start: one that commits late is still found by looking back this far. */
export const LATE_COMMIT_OVERLAP_MS = 5 * 60_000;

const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value ?? "");
const vectorLiteral = (values: number[]) => {
  if (values.length !== MEDIA_EMBEDDING_DIMENSIONS || values.some((value) => !Number.isFinite(value))) throw new Error("Invalid embedding.");
  return `[${values.join(",")}]`;
};

function entryFromRow(row: JsonObject): Omit<IndexEntry, "embedding"> | null {
  if (!row.e_media_id) return null;
  return {
    organization_id: String(row.organization_id), media_id: String(row.e_media_id), project_id: String(row.e_project_id ?? ""),
    model: String(row.e_model ?? ""), source_key: String(row.e_source_key ?? ""), status: String(row.e_status) as IndexStatus,
    attempts: Number(row.e_attempts) || 0, next_attempt_at: row.e_next_attempt_at ? iso(row.e_next_attempt_at) : null,
    error: String(row.e_error ?? ""), media_updated_at: iso(row.e_media_updated_at)
  };
}
const candidateFromRow = (row: JsonObject): IndexCandidate => ({
  organization_id: String(row.organization_id), id: String(row.id), document: (row.document || {}) as JsonObject,
  updated_at: iso(row.updated_at), entry: entryFromRow(row)
});
const ENTRY_COLUMNS = `e.media_id AS e_media_id, e.project_id AS e_project_id, e.model AS e_model, e.source_key AS e_source_key,
  e.status AS e_status, e.attempts AS e_attempts, e.next_attempt_at AS e_next_attempt_at, e.error AS e_error, ${EXACT("e.media_updated_at")} AS e_media_updated_at`;

let schema: Promise<boolean> | null = null;
let schemaFailedAt = 0;

function postgresStore(): MediaIndexStore {
  const ready = async () => {
    if (!isFirstMeasurePostgresEnabled()) return false;
    if (!schema && Date.now() - schemaFailedAt > 10 * 60_000) {
      schema = (async () => {
        await (await import("../platform/storage_postgres.js")).ensurePostgresPlatformStorage();
        await withPostgresDirectClient(async (client) => {
          await client.query("SELECT pg_advisory_lock(hashtext($1))", ["firstmate-media-search-schema-v1"]);
          try {
            await client.query(`
              CREATE EXTENSION IF NOT EXISTS vector;
              CREATE TABLE IF NOT EXISTS platform_media_embeddings (
                organization_id TEXT NOT NULL,
                media_id TEXT NOT NULL,
                project_id TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL,
                source_key TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                next_attempt_at TIMESTAMPTZ,
                error TEXT NOT NULL DEFAULT '',
                media_updated_at TIMESTAMPTZ NOT NULL,
                embedding halfvec(${MEDIA_EMBEDDING_DIMENSIONS}),
                indexed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                PRIMARY KEY (organization_id, media_id),
                FOREIGN KEY (organization_id, media_id) REFERENCES platform_media(organization_id, id) ON DELETE CASCADE
              );
              CREATE INDEX IF NOT EXISTS platform_media_embeddings_search_idx
                ON platform_media_embeddings(organization_id, project_id) WHERE status = 'indexed';
              CREATE INDEX IF NOT EXISTS platform_media_embeddings_retry_idx
                ON platform_media_embeddings(next_attempt_at) WHERE status = 'failed';
              CREATE INDEX IF NOT EXISTS platform_media_updated_idx ON platform_media(updated_at);
              CREATE TABLE IF NOT EXISTS platform_media_index_state (
                id TEXT PRIMARY KEY,
                cursor_at TIMESTAMPTZ NOT NULL,
                model TEXT NOT NULL DEFAULT '',
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
              );
            `);
          } finally {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", ["firstmate-media-search-schema-v1"]).catch(() => undefined);
          }
        });
        return true;
      })().catch((error) => {
        schema = null; schemaFailedAt = Date.now();
        console.warn(JSON.stringify({ event: "media_search_schema_unavailable", error: String((error as Error)?.message || error) }));
        return false;
      });
    }
    return schema ? await schema : false;
  };
  return {
    ready,
    async readState() {
      const found = await queryPostgres(`SELECT ${EXACT("cursor_at")} AS cursor_at, model FROM platform_media_index_state WHERE id = 'media'`);
      const row = found.rows[0];
      return row ? { cursor: iso(row.cursor_at), model: String(row.model || "") } : { cursor: EPOCH, model: "" };
    },
    async writeState(state) {
      await queryPostgres(`INSERT INTO platform_media_index_state(id, cursor_at, model) VALUES('media', $1, $2)
        ON CONFLICT(id) DO UPDATE SET cursor_at = EXCLUDED.cursor_at, model = EXCLUDED.model, updated_at = now()`, [state.cursor, state.model]);
    },
    async changedMedia(since, model, limit) {
      const found = await queryPostgres(`
        SELECT m.organization_id, m.id, m.document, ${EXACT("m.updated_at")} AS updated_at, ${ENTRY_COLUMNS}
        FROM platform_media m
        LEFT JOIN platform_media_embeddings e ON e.organization_id = m.organization_id AND e.media_id = m.id
        WHERE m.updated_at > $1::timestamptz - make_interval(secs => $4::double precision / 1000)
          AND (e.media_id IS NULL OR e.media_updated_at < m.updated_at OR (e.status = 'indexed' AND e.model <> $2))
        ORDER BY m.updated_at, m.organization_id, m.id
        LIMIT $3`, [since, model, limit, LATE_COMMIT_OVERLAP_MS]);
      return found.rows.map(candidateFromRow);
    },
    async dueRetries(limit) {
      const found = await queryPostgres(`
        SELECT m.organization_id, m.id, m.document, ${EXACT("m.updated_at")} AS updated_at, ${ENTRY_COLUMNS}
        FROM platform_media_embeddings e
        JOIN platform_media m ON m.organization_id = e.organization_id AND m.id = e.media_id
        WHERE e.status = 'failed' AND e.next_attempt_at <= now()
        ORDER BY e.next_attempt_at
        LIMIT $1`, [limit]);
      return found.rows.map(candidateFromRow);
    },
    async save(entries) {
      for (const entry of entries) {
        const vector = entry.embedding ? vectorLiteral(entry.embedding) : null;
        await queryPostgres(`
          INSERT INTO platform_media_embeddings(organization_id, media_id, project_id, model, source_key, status, attempts,
            next_attempt_at, error, media_updated_at, embedding, indexed_at)
          VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::halfvec, now())
          ON CONFLICT(organization_id, media_id) DO UPDATE SET
            project_id = EXCLUDED.project_id, model = EXCLUDED.model, source_key = EXCLUDED.source_key, status = EXCLUDED.status,
            attempts = EXCLUDED.attempts, next_attempt_at = EXCLUDED.next_attempt_at, error = EXCLUDED.error,
            media_updated_at = EXCLUDED.media_updated_at, indexed_at = now(),
            embedding = CASE WHEN $12 THEN EXCLUDED.embedding WHEN EXCLUDED.status = 'indexed' THEN platform_media_embeddings.embedding ELSE NULL END`,
        [entry.organization_id, entry.media_id, entry.project_id, entry.model, entry.source_key, entry.status, entry.attempts,
          entry.next_attempt_at, entry.error.slice(0, 500), entry.media_updated_at, vector, entry.embedding !== undefined]).catch((error: { code?: string }) => {
          // The media was deleted while it was being embedded: nothing to index.
          if (error?.code !== "23503") throw error;
        });
      }
    },
    async nearest(orgId, model, vector, options) {
      // An exact scan of one organization's (or one project's) photos, which is what search is ever asked for;
      // docs/optimization-backlog.md "Photo search scans an organization's vectors" says when an index would pay.
      // Check the description's keywords only on the bounded shortlist. A small detail can have a
      // weak whole-picture similarity even when the vision model explicitly identified it.
      const found = await queryPostgres(`
        SELECT n.media_id, n.project_id, n.score, (m.document #> '{metadata,ai_keywords}') ? $6::text AS keyword_match
        FROM (
          SELECT organization_id, media_id, project_id, 1 - (embedding <=> $3::halfvec) AS score
          FROM platform_media_embeddings
          WHERE organization_id = $1 AND status = 'indexed' AND model = $2 AND ($4 = '' OR project_id = $4)
          ORDER BY embedding <=> $3::halfvec
          LIMIT $5
        ) n JOIN platform_media m ON m.organization_id = n.organization_id AND m.id = n.media_id
        ORDER BY n.score DESC, n.media_id`, [orgId, model, vectorLiteral(vector), options.projectId || "", options.limit, options.keyword || ""]);
      return found.rows.map((row) => ({ media_id: String(row.media_id), project_id: String(row.project_id || ""), score: Number(row.score), keywordMatch: row.keyword_match === true }));
    },
    async counts(orgId, model, projectId = "") {
      const found = await queryPostgres(`
        SELECT status, count(*)::int AS count FROM platform_media_embeddings
        WHERE organization_id = $1 AND (status <> 'indexed' OR model = $2) AND ($3 = '' OR project_id = $3)
        GROUP BY status`, [orgId, model, projectId]);
      const counts: Record<IndexStatus, number> = { indexed: 0, failed: 0, skipped: 0 };
      for (const row of found.rows) if (row.status in counts) counts[row.status as IndexStatus] = Number(row.count) || 0;
      return counts;
    }
  };
}

/** The same contract kept in memory, for tests (and a development machine with no pgvector). */
export function createMemoryMediaIndexStore(media: () => Array<{ organization_id: string; id: string; document: JsonObject; updated_at: string }>): MediaIndexStore & { entries: Map<string, IndexEntry> } {
  const entries = new Map<string, IndexEntry>();
  let state = { cursor: EPOCH, model: "" };
  const key = (orgId: string, mediaId: string) => `${orgId}\u0000${mediaId}`;
  const strip = (entry: IndexEntry | undefined) => { if (!entry) return null; const { embedding: _embedding, ...rest } = entry; return rest; };
  const cosine = (a: number[], b: number[]) => a.reduce((sum, value, index) => sum + value * (b[index] || 0), 0);
  return {
    entries,
    ready: async () => true,
    readState: async () => ({ ...state }),
    writeState: async (next) => { state = { ...next }; },
    async changedMedia(since, model, limit) {
      const from = Date.parse(since) - LATE_COMMIT_OVERLAP_MS;
      return media()
        .filter((row) => Date.parse(row.updated_at) > from)
        .filter((row) => {
          const entry = entries.get(key(row.organization_id, row.id));
          return !entry || Date.parse(entry.media_updated_at) < Date.parse(row.updated_at) || (entry.status === "indexed" && entry.model !== model);
        })
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.organization_id.localeCompare(b.organization_id) || a.id.localeCompare(b.id))
        .slice(0, limit)
        .map((row) => ({ ...row, entry: strip(entries.get(key(row.organization_id, row.id))) }));
    },
    async dueRetries(limit) {
      const now = Date.now();
      const rows = new Map(media().map((row) => [key(row.organization_id, row.id), row]));
      return [...entries.values()]
        .filter((entry) => entry.status === "failed" && entry.next_attempt_at && Date.parse(entry.next_attempt_at) <= now && rows.has(key(entry.organization_id, entry.media_id)))
        .slice(0, limit)
        .map((entry) => ({ ...rows.get(key(entry.organization_id, entry.media_id))!, entry: strip(entry) }));
    },
    async save(list) {
      const present = new Set(media().map((row) => key(row.organization_id, row.id)));
      for (const entry of list) {
        const id = key(entry.organization_id, entry.media_id);
        if (!present.has(id)) continue;
        const previous = entries.get(id);
        const embedding = entry.embedding !== undefined ? entry.embedding : entry.status === "indexed" ? previous?.embedding : null;
        entries.set(id, { ...entry, embedding });
      }
    },
    async nearest(orgId, model, vector, options) {
      const keywords = new Map(media().filter(row => row.organization_id === orgId)
        .map(row => [row.id, (row.document.metadata as JsonObject | undefined)?.ai_keywords]));
      return [...entries.values()]
        .filter((entry) => entry.organization_id === orgId && entry.status === "indexed" && entry.model === model && entry.embedding)
        .filter((entry) => !options.projectId || entry.project_id === options.projectId)
        .map((entry) => {
          const words = keywords.get(entry.media_id);
          return { media_id: entry.media_id, project_id: entry.project_id, score: cosine(entry.embedding!, vector),
            keywordMatch: Array.isArray(words) && words.includes(options.keyword) };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, options.limit);
    },
    async counts(orgId, model, projectId = "") {
      const counts: Record<IndexStatus, number> = { indexed: 0, failed: 0, skipped: 0 };
      for (const entry of entries.values()) {
        if (entry.organization_id !== orgId || (projectId && entry.project_id !== projectId)) continue;
        if (entry.status === "indexed" && entry.model !== model) continue;
        counts[entry.status] += 1;
      }
      return counts;
    }
  };
}

let override: MediaIndexStore | null = null;
let postgres: MediaIndexStore | null = null;

export function mediaIndexStore(): MediaIndexStore {
  return override || (postgres ??= postgresStore());
}

export function setMediaIndexStoreForTests(store: MediaIndexStore | null) {
  override = store;
}
