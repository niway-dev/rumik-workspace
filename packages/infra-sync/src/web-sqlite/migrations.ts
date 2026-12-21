import {
  REPLICA_V1_SQL,
  REPLICA_V2_SQL,
  REPLICA_V3_SQL,
  REPLICA_V4_SQL,
  REPLICA_V5_SQL,
  REPLICA_V6_SQL,
} from "@rumik/domain/sync";
import { NewerSchemaError } from "./errors";
import type { SqlDb } from "./sql-db";

/**
 * Ordered schema steps of a replica file, the same list the desktop runs (its Rust twin is
 * `REPLICA_MIGRATIONS` in `schema.rs`). Step `n` runs once, when `PRAGMA user_version` is below
 * `n + 1`, and the pragma is bumped in the same transaction. Append new steps; never edit a
 * shipped one. A step added here must reach the desktop too: both read the same version.
 */
export const REPLICA_MIGRATIONS: readonly string[] = [
  REPLICA_V1_SQL,
  REPLICA_V2_SQL,
  REPLICA_V3_SQL,
  REPLICA_V4_SQL,
  REPLICA_V5_SQL,
  REPLICA_V6_SQL,
];

/**
 * The web's cache bookkeeping for opened bodies. It sits OUTSIDE the numbered migrations, so the
 * web and the desktop keep one `user_version` meaning: the desktop file never has this table.
 * `rows` holds the body; this table says when it was last used and how big it is.
 */
export const BODY_LRU_SQL = `
CREATE TABLE IF NOT EXISTS body_lru (id TEXT PRIMARY KEY, scope_key TEXT NOT NULL,
  last_accessed_at INTEGER NOT NULL, byte_size INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS body_lru_accessed ON body_lru (last_accessed_at ASC);
`;

export function readUserVersion(db: SqlDb): number {
  return Number(db.one<{ user_version: number }>("PRAGMA user_version")?.user_version ?? 0);
}

/**
 * Refuses a file written by a newer build. It runs before any pragma changes the file, and the
 * migration loop below would otherwise accept such a file silently. It only reads.
 */
export function refuseNewer(db: SqlDb): void {
  const current = readUserVersion(db);
  if (current > REPLICA_MIGRATIONS.length) {
    throw new NewerSchemaError(current, REPLICA_MIGRATIONS.length);
  }
}

/** Brings a replica file up to date, one `BEGIN IMMEDIATE` transaction per step. */
export function migrate(db: SqlDb): void {
  refuseNewer(db);
  REPLICA_MIGRATIONS.forEach((sql, index) => {
    const version = index + 1;
    if (readUserVersion(db) >= version) return;
    db.transaction(() => {
      // Another connection may have run the step between the check and the lock.
      if (readUserVersion(db) >= version) return;
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version}`);
    });
  });
}
