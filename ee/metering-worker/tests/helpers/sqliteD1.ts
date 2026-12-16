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
  /**
   * Makes a later `batch()` throw this error once, after rolling back: the next call, or the one
   * after `skip` successful calls.
   */
  failNextBatch(error: Error, skip?: number): void;
  /** Runs `fn` just before the `batch()` after `skip` calls executes: a concurrent request's write. */
  beforeBatch(fn: () => void, skip?: number): void;
  /** Makes the `batch()` after `skip` calls commit, then throw: a write whose response was lost. */
  loseNextBatchResponse(skip?: number): void;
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
  let pendingFailure: { error: Error; skip: number } | null = null;
  let hook: { fn: () => void; skip: number } | null = null;
  let lostResponse: { skip: number } | null = null;

  /** D1 rejects these at runtime; the mock does too, so a test cannot pass on what D1 would refuse. */
  const D1_MAX_PARAMS = 100;
  const D1_MAX_SQL_BYTES = 100_000;
  const assertD1Limits = (sql: string, params: unknown[]): void => {
    if (params.length > D1_MAX_PARAMS)
      throw new Error(`D1_ERROR: too many SQL variables (${params.length} > ${D1_MAX_PARAMS})`);
    if (sql.length > D1_MAX_SQL_BYTES) throw new Error("D1_ERROR: statement too long");
    if (params.includes(undefined)) throw new Error("D1_ERROR: undefined bound value");
  };

  const makeStatement = (sql: string, params: unknown[]): D1PreparedStatement => {
    const stmt: Record<string, unknown> = {
      __sql: sql,
      __params: params,
      bind: (...next: unknown[]) => makeStatement(sql, next),
      run: async () => {
        assertD1Limits(sql, params);
        log.push(sql);
        const info = sqlite.prepare(sql).run(...params) as { changes?: number | bigint };
        return { success: true, meta: { changes: Number(info?.changes ?? 0) }, results: [] };
      },
      all: async () => {
        assertD1Limits(sql, params);
        log.push(sql);
        return { success: true, meta: {}, results: sqlite.prepare(sql).all(...params) };
      },
      first: async () => {
        assertD1Limits(sql, params);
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
      if (statements.length === 0) throw new Error("D1_ERROR: batch needs at least one statement");
      if (hook !== null) {
        if (hook.skip === 0) {
          const { fn } = hook;
          hook = null;
          fn();
        } else hook.skip -= 1;
      }
      sqlite.exec("BEGIN");
      let committed = false;
      try {
        if (pendingFailure !== null) {
          if (pendingFailure.skip === 0) {
            const { error } = pendingFailure;
            pendingFailure = null;
            throw error;
          }
          pendingFailure.skip -= 1;
        }
        const out: unknown[] = [];
        for (const statement of statements) {
          const { __sql, __params } = statement as unknown as {
            __sql: string;
            __params: unknown[];
          };
          assertD1Limits(__sql, __params);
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
        committed = true;
        if (lostResponse !== null) {
          if (lostResponse.skip === 0) {
            lostResponse = null;
            throw new Error("D1_ERROR: network connection lost");
          }
          lostResponse.skip -= 1;
        }
        return out;
      } catch (error) {
        if (!committed) sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    query: <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[],
    beforeBatch: (fn: () => void, skip = 0) => {
      hook = { fn, skip };
    },
    loseNextBatchResponse: (skip = 0) => {
      lostResponse = { skip };
    },
    failNextBatch: (error: Error, skip = 0) => {
      pendingFailure = { error, skip };
    },
  };
  return db as unknown as MockD1;
}
