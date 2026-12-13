// @vitest-environment node
import { NewerSchemaError } from "@rumik/infra-sync/web-sqlite";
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
});
