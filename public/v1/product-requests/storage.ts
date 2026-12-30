import path from "node:path";
import { env } from "../src/config/env.js";
import { openSqlStore, type SqlStore } from "../platform/sql_store.js";

/**
 * Requests people send FirstMate (docs/architecture/product-requests.md): ideas, problems and questions, in their own
 * words. A **request** is what one person sent and never changes. A **topic** is what it is about: every request starts
 * as its own topic, and FirstMate staff merge topics that mean the same thing, so "how many organizations asked" is a
 * count of the topic's requests. Merging moves requests between topics; it never edits or removes one.
 */
let database: SqlStore | undefined;
export function productRequestStore() {
  return database ??= openSqlStore({
    id: "product-requests",
    schemaVersion: 1,
    filename: path.resolve(env.platformStorageRoot, "product_requests.sqlite"),
    initialize: async (db) => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS product_request_topics (
          id          TEXT PRIMARY KEY,
          title       TEXT NOT NULL,
          type        TEXT NOT NULL,
          status      TEXT NOT NULL,
          note        TEXT NOT NULL DEFAULT '',
          merged_into TEXT NOT NULL DEFAULT '',
          revision    INTEGER NOT NULL DEFAULT 1,
          created_at  TEXT NOT NULL,
          updated_at  TEXT NOT NULL,
          updated_by  TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS product_requests (
          id                TEXT PRIMARY KEY,
          topic_id          TEXT NOT NULL,
          created_at        TEXT NOT NULL,
          organization_id   TEXT NOT NULL,
          organization_name TEXT NOT NULL DEFAULT '',
          user_id           TEXT NOT NULL,
          user_name         TEXT NOT NULL DEFAULT '',
          user_email        TEXT NOT NULL DEFAULT '',
          type              TEXT NOT NULL,
          body              TEXT NOT NULL,
          source            TEXT NOT NULL,
          context_json      TEXT NOT NULL DEFAULT '{}',
          attachments_json  TEXT NOT NULL DEFAULT '[]',
          email_state       TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_product_requests_topic ON product_requests(topic_id, created_at);
        CREATE INDEX IF NOT EXISTS idx_product_requests_time ON product_requests(created_at, id);
        CREATE INDEX IF NOT EXISTS idx_product_requests_org ON product_requests(organization_id, user_id, created_at);
        CREATE TABLE IF NOT EXISTS product_request_events (
          id          TEXT PRIMARY KEY,
          created_at  TEXT NOT NULL,
          topic_id    TEXT NOT NULL,
          actor       TEXT NOT NULL,
          action      TEXT NOT NULL,
          detail_json TEXT NOT NULL DEFAULT '{}'
        );
        CREATE INDEX IF NOT EXISTS idx_product_request_events_topic ON product_request_events(topic_id, created_at);
        CREATE TABLE IF NOT EXISTS product_request_keys (
          id           TEXT PRIMARY KEY,
          name         TEXT NOT NULL,
          key_hash     TEXT NOT NULL UNIQUE,
          prefix       TEXT NOT NULL,
          scope        TEXT NOT NULL,
          created_by   TEXT NOT NULL,
          created_at   BIGINT NOT NULL,
          expires_at   BIGINT NOT NULL,
          last_used_at BIGINT NOT NULL DEFAULT 0,
          revoked_at   BIGINT NOT NULL DEFAULT 0,
          revoked_by   TEXT NOT NULL DEFAULT ''
        );
      `);
    }
  });
}
