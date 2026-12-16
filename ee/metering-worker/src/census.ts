import { CENSUS_INSERT_CHUNK, MAX_CENSUS_ROWS } from "./constants";

/** The tables the Convex census reads; the same list as `convex/meteringCensus.ts`. */
export const CENSUS_TABLES = [
  "issues",
  "docs",
  "bodies",
  "docRevisionBodies",
  "comments",
  "operations",
] as const;

export class CensusError extends Error {}

export type CensusRow = { workspaceId: string; table: string; rows: number; bytes: number };
export type Census = { deployment: string; snapshotAt: number; entries: CensusRow[] };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEPLOYMENT_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_FUTURE_MS = 5 * 60_000;

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** Validates one census snapshot: per-table, per-workspace row counts and approximate bytes. */
export function parseCensus(input: unknown, now: number): Census {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new CensusError("the census must be a JSON object");
  const raw = input as Record<string, unknown>;
  if (typeof raw.deployment !== "string" || !DEPLOYMENT_RE.test(raw.deployment))
    throw new CensusError("deployment must be a Convex deployment name");
  const snapshotAt = raw.snapshot_at === undefined ? now : raw.snapshot_at;
  if (!isCount(snapshotAt) || snapshotAt > now + MAX_FUTURE_MS)
    throw new CensusError("snapshot_at must be a past unix time in milliseconds");
  const tables = raw.tables;
  if (typeof tables !== "object" || tables === null || Array.isArray(tables))
    throw new CensusError("tables must be an object of table name to workspace rows");

  const entries: CensusRow[] = [];
  const seen = new Set<string>();
  for (const [table, list] of Object.entries(tables)) {
    if (!(CENSUS_TABLES as readonly string[]).includes(table))
      throw new CensusError(`unknown census table: ${table.slice(0, 40)}`);
    if (!Array.isArray(list)) throw new CensusError(`tables.${table} must be an array`);
    for (const item of list) {
      const row = (typeof item === "object" && item !== null ? item : {}) as Record<
        string,
        unknown
      >;
      const workspaceId = row.workspace_id;
      if (typeof workspaceId !== "string" || !UUID_RE.test(workspaceId))
        throw new CensusError(`tables.${table}: workspace_id must be a UUID`);
      if (!isCount(row.rows) || !isCount(row.bytes))
        throw new CensusError(`tables.${table}: rows and bytes must be integers of at least 0`);
      const key = `${table}\u0000${workspaceId}`;
      // Two entries for one workspace and table would be the same page counted twice.
      if (seen.has(key)) throw new CensusError(`tables.${table}: duplicate workspace_id`);
      seen.add(key);
      entries.push({ workspaceId, table, rows: row.rows, bytes: row.bytes });
      if (entries.length > MAX_CENSUS_ROWS)
        throw new CensusError(`a census may carry at most ${MAX_CENSUS_ROWS} rows`);
    }
  }
  if (entries.length === 0) throw new CensusError("the census has no rows");
  return { deployment: raw.deployment, snapshotAt, entries };
}

const COLUMNS = [
  "deployment",
  "snapshot_at",
  "workspace_id",
  "table_name",
  "row_count",
  "approx_bytes",
];

/**
 * Stores a snapshot in one transaction. A snapshot is one `(deployment, snapshot_at)`: posting the
 * same instant again replaces all of it, so a retry never doubles the bytes.
 */
export async function storeCensus(db: D1Database, census: Census): Promise<number> {
  const statements: D1PreparedStatement[] = [
    db
      .prepare("DELETE FROM storage_census_snapshots WHERE deployment = ? AND snapshot_at = ?")
      .bind(census.deployment, census.snapshotAt),
  ];
  for (let i = 0; i < census.entries.length; i += CENSUS_INSERT_CHUNK) {
    const chunk = census.entries.slice(i, i + CENSUS_INSERT_CHUNK);
    statements.push(
      db
        .prepare(
          `INSERT INTO storage_census_snapshots (${COLUMNS.join(", ")}) VALUES ` +
            chunk.map(() => `(${COLUMNS.map(() => "?").join(", ")})`).join(", "),
        )
        .bind(
          ...chunk.flatMap((entry) => [
            census.deployment,
            census.snapshotAt,
            entry.workspaceId,
            entry.table,
            entry.rows,
            entry.bytes,
          ]),
        ),
    );
  }
  await db.batch(statements);
  return census.entries.length;
}
