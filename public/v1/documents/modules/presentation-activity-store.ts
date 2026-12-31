import path from "node:path";
import { env } from "../../src/config/env.js";
import { openSqlStore, type SqlStore } from "../../platform/sql_store.js";

/**
 * What happened while presentations were shown (docs/architecture/presentation-visuals.md, "What is recorded"). Four
 * layers, each made from the one before it, so a figure can always be made again and never drifts:
 *
 * - `batches`: what the pages sent, as sent. Kept for a limited time.
 * - `sittings`: one row for each time a presentation was gone through. A customer's visits are read from these.
 * - `customers`: one row for each customer (a draft) and presentation: what they ended up with, and what it came to.
 * - `totals`: for a presentation and a day, how many of what. Every report reads these and nothing else, so its cost does
 *   not grow with how much was recorded.
 *
 * `dirty` names the days whose totals are to be made again.
 */
let database: SqlStore | undefined;
export function activityStore() {
  return database ??= openSqlStore({
    id: "presentation-activity",
    schemaVersion: 1,
    filename: path.resolve(env.platformStorageRoot, "presentation_activity.sqlite"),
    initialize: async (db) => {
      await db.exec(`
        CREATE TABLE IF NOT EXISTS presentation_activity_batches (
          organization_id TEXT NOT NULL,
          sitting         TEXT NOT NULL,
          part            INTEGER NOT NULL,
          share_id        TEXT NOT NULL DEFAULT '',
          received_at     TEXT NOT NULL,
          day             TEXT NOT NULL,
          events_json     TEXT NOT NULL,
          PRIMARY KEY (organization_id, sitting, part)
        );
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_batches_share ON presentation_activity_batches(organization_id, share_id, received_at);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_batches_day ON presentation_activity_batches(received_at);
        CREATE TABLE IF NOT EXISTS presentation_activity_sittings (
          organization_id TEXT NOT NULL,
          sitting         TEXT NOT NULL,
          module_id       TEXT NOT NULL,
          version         TEXT NOT NULL,
          presentation_id TEXT NOT NULL,
          subject         TEXT NOT NULL,
          project_id      TEXT NOT NULL,
          branch_id       TEXT NOT NULL,
          how             TEXT NOT NULL,
          person_id       TEXT NOT NULL,
          share_id        TEXT NOT NULL DEFAULT '',
          day             TEXT NOT NULL,
          began_at        TEXT NOT NULL,
          last_at         TEXT NOT NULL,
          ended           INTEGER NOT NULL DEFAULT 0,
          counted         INTEGER NOT NULL DEFAULT 0,
          ms              BIGINT NOT NULL DEFAULT 0,
          data_json       TEXT NOT NULL,
          mark            TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (organization_id, sitting)
        );
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_sittings_day ON presentation_activity_sittings(organization_id, module_id, day);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_sittings_subject ON presentation_activity_sittings(organization_id, subject);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_sittings_project ON presentation_activity_sittings(organization_id, project_id, began_at);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_sittings_age ON presentation_activity_sittings(day);
        CREATE TABLE IF NOT EXISTS presentation_activity_customers (
          organization_id TEXT NOT NULL,
          subject         TEXT NOT NULL,
          module_id       TEXT NOT NULL,
          presentation_id TEXT NOT NULL,
          document_id     TEXT NOT NULL DEFAULT '',
          project_id      TEXT NOT NULL,
          first_sitting   TEXT NOT NULL DEFAULT '',
          first_day       TEXT NOT NULL DEFAULT '',
          outcome         TEXT NOT NULL DEFAULT 'open',
          outcome_at      TEXT NOT NULL DEFAULT '',
          cents           BIGINT NOT NULL DEFAULT 0,
          picks_json      TEXT NOT NULL DEFAULT '[]',
          stale_at        TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (organization_id, subject, module_id)
        );
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_customers_day ON presentation_activity_customers(organization_id, module_id, first_day);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_customers_document ON presentation_activity_customers(organization_id, document_id);
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_customers_stale ON presentation_activity_customers(stale_at) WHERE stale_at <> '';
        CREATE TABLE IF NOT EXISTS presentation_activity_totals (
          organization_id TEXT NOT NULL,
          module_id       TEXT NOT NULL,
          day             TEXT NOT NULL,
          seq             INTEGER NOT NULL,
          version         TEXT NOT NULL,
          person_id       TEXT NOT NULL,
          branch_id       TEXT NOT NULL,
          how             TEXT NOT NULL,
          outcome         TEXT NOT NULL,
          kind            TEXT NOT NULL,
          slide           TEXT NOT NULL DEFAULT '',
          node            TEXT NOT NULL DEFAULT '',
          what            TEXT NOT NULL DEFAULT '',
          value           TEXT NOT NULL DEFAULT '',
          label           TEXT NOT NULL DEFAULT '',
          bucket          INTEGER NOT NULL DEFAULT 0,
          n               INTEGER NOT NULL DEFAULT 0,
          times           INTEGER NOT NULL DEFAULT 0,
          ms              BIGINT NOT NULL DEFAULT 0,
          cents           BIGINT NOT NULL DEFAULT 0,
          PRIMARY KEY (organization_id, module_id, day, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_presentation_activity_totals_kind ON presentation_activity_totals(organization_id, kind, day);
        CREATE TABLE IF NOT EXISTS presentation_activity_dirty (
          organization_id TEXT NOT NULL,
          module_id       TEXT NOT NULL,
          day             TEXT NOT NULL,
          at              TEXT NOT NULL,
          PRIMARY KEY (organization_id, module_id, day)
        );
      `);
    }
  });
}
export const ACTIVITY_TABLES = ["batches", "sittings", "customers", "totals", "dirty"].map((name) => `presentation_activity_${name}`);
