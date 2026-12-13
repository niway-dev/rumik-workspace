import { CorruptReplicaError } from "./errors";

/** SQLite primary result codes the store reacts to. */
export const SQLITE_FULL = 13;
export const SQLITE_CORRUPT = 11;
export const SQLITE_NOTADB = 26;

export type SqlValue = string | number | bigint | null;

type ExecOptions = {
  sql: string;
  bind?: SqlValue[];
  rowMode?: "object";
  returnValue?: "resultRows";
};

/**
 * The part of `@sqlite.org/sqlite-wasm`'s `oo1.DB` the store uses. It is structural on purpose:
 * this package never imports the WASM module, so the worker that loads it (and a Node test)
 * hands an open database in. `exec` is typed loosely because the real one has dozens of
 * overloads; {@link SqlDb} calls it with the one options shape below.
 */
export interface Oo1DatabaseLike {
  exec: (...args: never[]) => unknown;
  close(): void;
}

/** One statement runner over an open database; every method is synchronous. */
export class SqlDb {
  constructor(private readonly db: Oo1DatabaseLike) {}

  /** Every statement goes through here, so a corrupt file is reported the same way on any path. */
  private execute(options: ExecOptions): unknown {
    try {
      return (this.db.exec as (options: ExecOptions) => unknown)(options);
    } catch (error) {
      throw translateError(error);
    }
  }

  /** Runs one or more statements with no parameters. */
  exec(sql: string): void {
    this.execute({ sql });
  }

  run(sql: string, bind: SqlValue[] = []): void {
    this.execute({ sql, bind });
  }

  all<T extends Record<string, unknown>>(sql: string, bind: SqlValue[] = []): T[] {
    return this.execute({ sql, bind, rowMode: "object", returnValue: "resultRows" }) as T[];
  }

  one<T extends Record<string, unknown>>(sql: string, bind: SqlValue[] = []): T | undefined {
    return this.all<T>(sql, bind)[0];
  }

  close(): void {
    this.db.close();
  }

  /** One transaction: `fn` runs between `BEGIN IMMEDIATE` and `COMMIT`; a throw rolls back. */
  transaction<T>(fn: () => T): T {
    this.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.exec("ROLLBACK");
      } catch {
        // The failure that caused the rollback already closed the transaction.
      }
      throw error;
    }
  }
}

/** The SQLite result code of an error from `@sqlite.org/sqlite-wasm`, primary code only. */
export function resultCodeOf(error: unknown): number | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { resultCode?: unknown }).resultCode;
  return typeof code === "number" ? code & 0xff : null;
}

export function isSqliteFull(error: unknown): boolean {
  return resultCodeOf(error) === SQLITE_FULL;
}

/** Turns the errors that mean "this file is not a database" into {@link CorruptReplicaError}. */
export function translateError(error: unknown): unknown {
  const code = resultCodeOf(error);
  return code === SQLITE_CORRUPT || code === SQLITE_NOTADB ? new CorruptReplicaError(error) : error;
}
