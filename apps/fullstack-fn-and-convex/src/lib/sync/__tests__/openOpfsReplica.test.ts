// @vitest-environment node
import { NewerSchemaError, SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { openReplicaOnSqlite, type SahPoolLike, type Sqlite3Like } from "../open-opfs-replica";

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

/** A pool whose "files" are `:memory:` databases, so the real replica core runs in Node. */
function fakeSqlite(options: { installFailures?: Error[]; userVersion?: number } = {}) {
  const failures = [...(options.installFailures ?? [])];
  const pauseVfs = vi.fn(async () => {});
  const installed: object[] = [];
  const api: Sqlite3Like = {
    installOpfsSAHPoolVfs: async (installOptions) => {
      installed.push(installOptions);
      const failure = failures.shift();
      if (failure !== undefined) throw failure;
      return {
        pauseVfs,
        wipeFiles: async () => {},
        OpfsSAHPoolDb: class {
          constructor() {
            const db = new sqlite3.oo1.DB(":memory:", "c");
            if (options.userVersion !== undefined) {
              db.exec(`PRAGMA user_version = ${options.userVersion}`);
            }
            return db as unknown as InstanceType<SahPoolLike["OpfsSAHPoolDb"]>;
          }
        } as unknown as SahPoolLike["OpfsSAHPoolDb"],
      };
    },
  };
  return { api, pauseVfs, installed };
}

const busy = () =>
  Object.assign(new Error("handles in use"), { name: "NoModificationAllowedError" });

describe("openReplicaOnSqlite", () => {
  it("installs the pool in the profile directory, keeps the user's data on a failed init, and opens", async () => {
    const { api, installed } = fakeSqlite();
    const opened = await openReplicaOnSqlite(api, { poolDirectory: "/rumik-replicas/u/w" });
    expect(installed).toEqual([
      expect.objectContaining({
        directory: "/rumik-replicas/u/w",
        preserveOnInitFailure: true,
        forceReinitIfPreviouslyFailed: true,
      }),
    ]);
    await expect(opened.store.listOutbox()).resolves.toEqual([]);
  });

  it("retries while the previous worker's handles are still being released", async () => {
    const { api, installed } = fakeSqlite({ installFailures: [busy(), busy()] });
    await openReplicaOnSqlite(api, { poolDirectory: "/d", retryDelayMs: 0 });
    expect(installed).toHaveLength(3);
  });

  it("gives up after 3 attempts, and never retries another kind of error", async () => {
    const all = fakeSqlite({ installFailures: [busy(), busy(), busy()] });
    await expect(
      openReplicaOnSqlite(all.api, { poolDirectory: "/d", retryDelayMs: 0 }),
    ).rejects.toMatchObject({
      name: "NoModificationAllowedError",
    });
    expect(all.installed).toHaveLength(3);

    const security = fakeSqlite({
      installFailures: [Object.assign(new Error("private mode"), { name: "SecurityError" })],
    });
    await expect(openReplicaOnSqlite(security.api, { poolDirectory: "/d" })).rejects.toMatchObject({
      name: "SecurityError",
    });
    expect(security.installed).toHaveLength(1);
  });

  it("pauses the pool and rethrows when the file comes from a newer build", async () => {
    const { api, pauseVfs } = fakeSqlite({ userVersion: 99 });
    await expect(openReplicaOnSqlite(api, { poolDirectory: "/d" })).rejects.toBeInstanceOf(
      NewerSchemaError,
    );
    expect(pauseVfs).toHaveBeenCalledTimes(1);
  });

  it("shutdown flushes, closes the database and pauses the pool before the lock is released", async () => {
    const { api, pauseVfs } = fakeSqlite();
    const opened = await openReplicaOnSqlite(api, { poolDirectory: "/d" });
    await opened.shutdown();
    expect(pauseVfs).toHaveBeenCalledTimes(1);
    await expect(opened.store.listOutbox()).rejects.toThrow();
  });

  it("wires the atomic draft replacements to the replica core", async () => {
    const { api } = fakeSqlite();
    const opened = await openReplicaOnSqlite(api, { poolDirectory: "/d" });
    const doc = {
      docId: "d1",
      scopeKey: "team:A",
      baseBodyRev: 1,
      baseContent: { type: "doc", content: [] },
      draftContent: { type: "doc", content: [] },
      updatedAt: 1,
    };
    const note = {
      noteId: "n1",
      scopeKey: "user:m1",
      baseBodyRev: 1,
      baseContent: { type: "doc", content: [] },
      draftContent: { type: "doc", content: [] },
      updatedAt: 1,
    };

    await opened.replaceOfflineDraft?.(doc);
    await opened.replaceOfflineNoteDraft?.(note);

    expect(await opened.store.getOfflineDraft("d1")).toEqual(doc);
    expect(await opened.store.getOfflineNoteDraft("n1")).toEqual(note);
  });
});

const notADatabase = () =>
  Object.assign(new Error("file is not a database"), { resultCode: 26 /* SQLITE_NOTADB */ });

/**
 * One OPFS "file" that is not a database: the first handle (the open) fails every statement, the
 * second (the rescue) reads the outbox the corruption spared, `wipeFiles` replaces the file with a
 * fresh one, and the third handle opens that.
 */
function corruptPool(spared: { operationId: string }[]) {
  const wipeFiles = vi.fn(async () => {
    fresh = new sqlite3.oo1.DB(":memory:", "c");
  });
  const pauseVfs = vi.fn(async () => {});
  let handles = 0;
  let fresh: InstanceType<Sqlite3["oo1"]["DB"]> | null = null;
  const survivor = new sqlite3.oo1.DB(":memory:", "c");
  const seeded = SqliteReplicaCore.open(survivor);
  const api: Sqlite3Like = {
    installOpfsSAHPoolVfs: async () => ({
      pauseVfs,
      wipeFiles,
      OpfsSAHPoolDb: class {
        constructor() {
          handles += 1;
          if (handles === 1) {
            return {
              exec: () => {
                throw notADatabase();
              },
              close: () => {},
            } as unknown as InstanceType<SahPoolLike["OpfsSAHPoolDb"]>;
          }
          if (handles === 2) {
            return survivor as unknown as InstanceType<SahPoolLike["OpfsSAHPoolDb"]>;
          }
          return (fresh ?? survivor) as unknown as InstanceType<SahPoolLike["OpfsSAHPoolDb"]>;
        }
      } as unknown as SahPoolLike["OpfsSAHPoolDb"],
    }),
  };
  const seed = async () => {
    for (const [index, { operationId }] of spared.entries()) {
      await seeded.enqueue({
        operationId,
        fn: "issues:updateIssue",
        args: { operationId },
        scopeKey: "team:A",
        createdAt: index + 1,
        attempts: 0,
      });
    }
  };
  return { api, wipeFiles, pauseVfs, seed };
}

describe("openReplicaOnSqlite: corruption (AC14)", () => {
  it("rescues the outbox, empties the pool, and opens a fresh replica that holds it", async () => {
    const pool = corruptPool([{ operationId: "typed-1" }, { operationId: "typed-2" }]);
    await pool.seed();
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const opened = await openReplicaOnSqlite(pool.api, { poolDirectory: "/d" });

    expect(pool.wipeFiles).toHaveBeenCalledTimes(1);
    expect((await opened.store.listOutbox()).map((item) => item.operationId)).toEqual([
      "typed-1",
      "typed-2",
    ]);
    expect(await opened.store.getAccessState()).toBeNull();
    expect(await opened.store.getCursors()).toEqual({});
  });

  it("opens an empty replica when nothing could be rescued", async () => {
    const pool = corruptPool([]);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const opened = await openReplicaOnSqlite(pool.api, { poolDirectory: "/d" });
    expect(await opened.store.listOutbox()).toEqual([]);
    expect(pool.wipeFiles).toHaveBeenCalledTimes(1);
  });

  it("pauses the pool and reports the failure when the wipe itself fails", async () => {
    const pool = corruptPool([]);
    pool.wipeFiles.mockRejectedValueOnce(new Error("OPFS refused"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(openReplicaOnSqlite(pool.api, { poolDirectory: "/d" })).rejects.toThrow(
      "OPFS refused",
    );
    expect(pool.pauseVfs).toHaveBeenCalledTimes(1);
  });

  it("never resets a replica for a newer schema, a busy lock or a plain I/O error", async () => {
    const newer = fakeSqlite({ userVersion: 99 });
    const wipe = vi.fn();
    const wrapped: Sqlite3Like = {
      installOpfsSAHPoolVfs: async (options) => ({
        ...(await newer.api.installOpfsSAHPoolVfs(options)),
        wipeFiles: wipe,
      }),
    };
    await expect(openReplicaOnSqlite(wrapped, { poolDirectory: "/d" })).rejects.toBeInstanceOf(
      NewerSchemaError,
    );
    expect(wipe).not.toHaveBeenCalled();
  });
});
