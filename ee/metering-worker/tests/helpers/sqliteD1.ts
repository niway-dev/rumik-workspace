import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The slice of a SQLite driver the mock needs; `node:sqlite` and `bun:sqlite` both satisfy it. */
type SqliteStatement = {
  run(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};
type SqliteDb = { exec(sql: string): void; prepare(sql: string): SqliteStatement };

async function openMemoryDb(): Promise<SqliteDb> {
  // Vitest runs under Node locally and may run under Bun elsewhere: take whichever driver exists.
  // The specifiers are variables so neither Vite nor tsc tries to resolve the one that is absent.
  const specifiers = ["node:sqlite", "bun:sqlite"];
  for (const specifier of specifiers) {
    try {
      const mod = (await import(/* @vite-ignore */ specifier)) as Record<string, unknown>;
      const Ctor = (mod.DatabaseSync ?? mod.Database) as new (path: string) => SqliteDb;
      return new Ctor(":memory:");
    } catch {
      // try the next driver
    }
  }
  throw new Error("No SQLite driver: need node:sqlite (Node 22.5+) or bun:sqlite");
}

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "migrations");

export type MockD1 = D1Database & {
  /** Every statement text executed, in order (a `batch` records each statement). */
  readonly log: string[];
  /** Number of `batch()` calls: one batch is one D1 transaction. */
  readonly batchCalls: number;
  /** Runs a read-only query directly against the underlying SQLite. */
  query<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  /** Makes the next `batch()` throw this error once, after rolling back. */
  failNextBatch(error: Error): void;
};

/**
 * A D1 stand-in backed by an in-memory SQLite with the real migrations applied, so the upserts,
 * the primary keys and `DELETE ... RETURNING` behave as they do on D1. `batch()` is one
 * transaction: it rolls back as a whole when any statement fails.
 */
export async function createMockD1(): Promise<MockD1> {
  const sqlite = await openMemoryDb();
  for (const file of readdirSync(MIGRATIONS_DIR).sort()) {
    if (file.endsWith(".sql")) sqlite.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  }

  const log: string[] = [];
  let batchCalls = 0;
  let pendingFailure: Error | null = null;

  const makeStatement = (sql: string, params: unknown[]): D1PreparedStatement => {
    const stmt: Record<string, unknown> = {
      __sql: sql,
      __params: params,
      bind: (...next: unknown[]) => makeStatement(sql, next),
      run: async () => {
        log.push(sql);
        const info = sqlite.prepare(sql).run(...params) as { changes?: number | bigint };
        return { success: true, meta: { changes: Number(info?.changes ?? 0) }, results: [] };
      },
      all: async () => {
        log.push(sql);
        return { success: true, meta: {}, results: sqlite.prepare(sql).all(...params) };
      },
      first: async () => {
        log.push(sql);
        return sqlite.prepare(sql).all(...params)[0] ?? null;
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };

  const db = {
    log,
    get batchCalls() {
      return batchCalls;
    },
    prepare: (sql: string) => makeStatement(sql, []),
    batch: async (statements: D1PreparedStatement[]) => {
      batchCalls += 1;
      sqlite.exec("BEGIN");
      try {
        if (pendingFailure !== null) {
          const error = pendingFailure;
          pendingFailure = null;
          throw error;
        }
        const out: unknown[] = [];
        for (const statement of statements) {
          const { __sql, __params } = statement as unknown as {
            __sql: string;
            __params: unknown[];
          };
          log.push(__sql);
          const stmt = sqlite.prepare(__sql);
          if (/^\s*(select|with)\b/i.test(__sql) || /\breturning\b/i.test(__sql)) {
            out.push({ success: true, meta: {}, results: stmt.all(...__params) });
          } else {
            const info = stmt.run(...__params) as { changes?: number | bigint };
            out.push({ success: true, meta: { changes: Number(info?.changes ?? 0) }, results: [] });
          }
        }
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    query: <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[],
    failNextBatch: (error: Error) => {
      pendingFailure = error;
    },
  };
  return db as unknown as MockD1;
}
