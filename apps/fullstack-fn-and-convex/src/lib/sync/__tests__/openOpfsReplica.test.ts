// @vitest-environment node
import { NewerSchemaError, SqliteReplicaCore } from "@rumik/infra-sync/web-sqlite";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openReplicaOnSqlite, type SahPoolLike, type Sqlite3Like } from "../open-opfs-replica";
import { runSqliteWorker, type OpenedReplica, type WorkerScope } from "../sqlite-worker-host";

type Sqlite3 = Awaited<ReturnType<typeof sqlite3InitModule>>;
let sqlite3: Sqlite3;

beforeAll(async () => {
  sqlite3 = await sqlite3InitModule();
});

const damagedBytes = new TextEncoder().encode("the damaged file");

function fakeOpfs(options: { refuse?: RegExp; files?: Map<string, Uint8Array> } = {}) {
  const files = options.files ?? new Map<string, Uint8Array>();
  const directory = (path: string): object => ({
    getDirectoryHandle: async (name: string) => directory(`${path}/${name}`),
    removeEntry: async (name: string) => {
      files.delete(`${path}/${name}`);
    },
    keys: async function* () {
      for (const file of [...files.keys()]) {
        if (file.slice(0, file.lastIndexOf("/")) === path) {
          yield file.slice(file.lastIndexOf("/") + 1);
        }
      }
    },
    getFileHandle: async (name: string) => ({
      getFile: async () => ({
        text: async () => new TextDecoder().decode(files.get(`${path}/${name}`)),
      }),
      createSyncAccessHandle: async () => {
        files.set(`${path}/${name}`, new Uint8Array());
        return {
          write: (bytes: Uint8Array) => {
            if (options.refuse?.test(name)) {
              throw Object.assign(new Error("no room"), { name: "QuotaExceededError" });
            }
            files.set(`${path}/${name}`, bytes.slice());
            return bytes.byteLength;
          },
          truncate: () => {},
          flush: () => {},
          close: () => {},
        };
      },
    }),
  });
  vi.stubGlobal("navigator", { storage: { getDirectory: async () => directory("") } });
  return files;
}

let kept: Map<string, Uint8Array>;
beforeEach(() => {
  kept = fakeOpfs();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
        exportFile: () => damagedBytes,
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
      exportFile: () => damagedBytes,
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
    await expect(openReplicaOnSqlite(pool.api, { poolDirectory: "/d" })).rejects.toMatchObject({
      name: "CorruptReplicaError",
      cause: { message: "OPFS refused" },
    });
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

type Statement = string | { sql: string };
type FailureRule = { matches: { test(sql: string): boolean }; resultCode: number };

function onePool() {
  let disk = new sqlite3.oo1.DB(":memory:", "c");
  const state: { failure: FailureRule | null } = { failure: null };
  const wipeFiles = vi.fn(async () => {
    disk = new sqlite3.oo1.DB(":memory:", "c");
    state.failure = null;
  });
  const exportFile = vi.fn(() => damagedBytes);
  const api: Sqlite3Like = {
    installOpfsSAHPoolVfs: async () => ({
      pauseVfs: async () => {},
      wipeFiles,
      exportFile,
      OpfsSAHPoolDb: class {
        constructor() {
          return {
            exec: (statement: Statement) => {
              const sql = typeof statement === "string" ? statement : statement.sql;
              if (state.failure?.matches.test(sql)) {
                throw Object.assign(new Error("sqlite failed"), {
                  resultCode: state.failure.resultCode,
                });
              }
              return (disk.exec as (statement: Statement) => unknown)(statement);
            },
            close: () => {},
          } as unknown as InstanceType<SahPoolLike["OpfsSAHPoolDb"]>;
        }
      } as unknown as SahPoolLike["OpfsSAHPoolDb"],
    }),
  };
  return { api, wipeFiles, exportFile, state };
}

const queued = {
  operationId: "typed-1",
  fn: "issues:updateIssue",
  args: {},
  scopeKey: "team:A",
  createdAt: 1,
  attempts: 0,
};

const unsyncedDraft = {
  docId: "d1",
  scopeKey: "team:A",
  baseBodyRev: 1,
  baseContent: { type: "doc", content: [] },
  draftContent: { type: "doc", content: [] },
  updatedAt: 1,
};

async function poolWithUnsyncedWork() {
  const pool = onePool();
  const opened = await openReplicaOnSqlite(pool.api, { poolDirectory: "/root/u/w" });
  await opened.store.enqueue(queued);
  await opened.store.putOfflineDraft(unsyncedDraft);
  return { ...pool, opened };
}

const keptPaths = () => [...kept.keys()];
const damagedCopies = () => keptPaths().filter((path) => path.includes("replica-damaged-"));
const rescueFiles = () => keptPaths().filter((path) => path.includes("replica-rescue-"));
const openPool = (api: Sqlite3Like) => openReplicaOnSqlite(api, { poolDirectory: "/root/u/w" });
const handedOver = {
  name: "CorruptReplicaError",
  queue: { outbox: [queued], docDrafts: [unsyncedDraft] },
};

describe("openReplicaOnSqlite: the damaged file is kept", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("copies it beside the pool before wiping, even when nothing in it can be read", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /./, resultCode: 11 };
    pool.wipeFiles.mockImplementationOnce(async () => {
      expect(damagedCopies().map((path) => kept.get(path))).toEqual([damagedBytes]);
      pool.state.failure = null;
    });

    const opened = await openPool(pool.api);

    expect(pool.wipeFiles).toHaveBeenCalledTimes(1);
    expect(damagedCopies()).toEqual([
      expect.stringMatching(/^\/root\/u\/w\/replica-damaged-\d+\.db$/),
    ]);
    expect(opened.unrecovered).toBe(true);
  });

  it.each([
    ["the copy cannot be written", /replica-damaged/],
    ["the rescue file cannot be written", /replica-rescue/],
  ])("keeps the file and hands the queue over when %s", async (_name, refuse) => {
    const pool = await poolWithUnsyncedWork();
    kept = fakeOpfs({ refuse });
    pool.state.failure = { matches: /user_version/, resultCode: 11 };

    await expect(openPool(pool.api)).rejects.toMatchObject(handedOver);

    expect(pool.wipeFiles).not.toHaveBeenCalled();
    expect(damagedCopies()).toEqual([]);
  });

  it("keeps the file and hands the queue over when it cannot be exported", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.exportFile.mockImplementation(() => {
      throw new Error("out of memory");
    });
    pool.state.failure = { matches: /user_version/, resultCode: 11 };

    await expect(openPool(pool.api)).rejects.toMatchObject(handedOver);

    expect(pool.wipeFiles).not.toHaveBeenCalled();
  });

  it("keeps the oldest copy and the two newest", async () => {
    const pool = await poolWithUnsyncedWork();
    let clock = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (clock += 1));
    const stamps: string[] = [];
    for (let rebuild = 0; rebuild < 5; rebuild += 1) {
      pool.state.failure = { matches: /user_version/, resultCode: 11 };
      await openPool(pool.api);
      stamps.push(
        damagedCopies()
          .sort((a, b) => stampOf(a) - stampOf(b))
          .at(-1)!,
      );
    }

    expect(damagedCopies().sort((a, b) => stampOf(a) - stampOf(b))).toEqual([
      stamps[0],
      stamps[3],
      stamps[4],
    ]);
  });
});

const stampOf = (path: string) => Number(/-(\d+)\.db$/.exec(path)?.[1]);

describe("openReplicaOnSqlite: a rebuild that is cut short", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("restores on the next open what a worker terminated after the wipe did not", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /user_version/, resultCode: 11 };
    const wipe = pool.wipeFiles.getMockImplementation()!;
    let wiped = () => {};
    const terminatedAfterWipe = new Promise<void>((resolve) => {
      wiped = resolve;
    });
    pool.wipeFiles.mockImplementationOnce(async () => {
      await wipe();
      wiped();
      await new Promise(() => {});
    });
    void openPool(pool.api);
    await terminatedAfterWipe;

    const next = await openPool(pool.api);

    expect(await next.store.listOutbox()).toEqual([queued]);
    expect(await next.store.listOfflineDrafts()).toEqual([unsyncedDraft]);
    expect(rescueFiles()).toEqual([]);
  });

  it("hands the queue over and keeps the rescue file until everything is back", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /user_version/, resultCode: 11 };
    const wipe = pool.wipeFiles.getMockImplementation()!;
    pool.wipeFiles.mockImplementationOnce(async () => {
      await wipe();
      pool.state.failure = { matches: /INTO offline_doc_drafts/, resultCode: 10 };
    });

    await expect(openPool(pool.api)).rejects.toMatchObject(handedOver);
    expect(rescueFiles()).toHaveLength(1);

    const stillShort = await openPool(pool.api);
    expect(await stillShort.store.listOfflineDrafts()).toEqual([]);
    expect(stillShort.unrecovered).toBe(true);
    expect(rescueFiles()).toHaveLength(1);

    pool.state.failure = null;
    const next = await openPool(pool.api);
    expect(await next.store.listOfflineDrafts()).toEqual([unsyncedDraft]);
    expect(rescueFiles()).toEqual([]);
  });

  it("puts into the fresh file what only the live connection could read", async () => {
    const pool = await poolWithUnsyncedWork();
    const liveOnly = { ...queued, operationId: "typed-live", createdAt: 2 };

    const queue = await pool.opened.reset!({ outbox: [liveOnly], rejected: [] });

    expect(queue.outbox).toEqual([queued, liveOnly]);
    const next = await openPool(pool.api);
    expect((await next.store.listOutbox()).map((item) => item.operationId)).toEqual([
      "typed-1",
      "typed-live",
    ]);
  });

  it("reports nothing lost when the live connection read what the file could not", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /FROM outbox ORDER BY/, resultCode: 11 };

    const queue = await pool.opened.reset!({ outbox: [queued], rejected: [] });

    expect(queue.unreadable ?? []).toEqual([]);
  });
});

describe("openReplicaOnSqlite: what does not rebuild", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it.each([
    ["a busy lock", 5],
    ["a locked table", 6],
    ["a read-only file", 8],
    ["an I/O error", 10],
    ["a full disk", 13],
    ["a file that cannot be opened", 14],
    ["a permission error", 23],
  ])("leaves the file alone on %s", async (_name, resultCode) => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /user_version/, resultCode };

    await expect(openReplicaOnSqlite(pool.api, { poolDirectory: "/root/u/w" })).rejects.toThrow(
      "sqlite failed",
    );

    expect(pool.wipeFiles).not.toHaveBeenCalled();
    expect(keptPaths()).toEqual([]);
  });
});

async function runWorker(api: Sqlite3Like, firstEvent = "ready") {
  const events: { type: string; [key: string]: unknown }[] = [];
  const waiting: (() => void)[] = [];
  let replica: OpenedReplica | null = null;
  const scope: WorkerScope = {
    postMessage: (message) => {
      events.push(message as (typeof events)[number]);
      for (const wake of waiting.splice(0)) wake();
    },
    onmessage: null,
  };
  const event = async (type: string) => {
    while (!events.some((entry) => entry.type === type)) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    return events.find((entry) => entry.type === type)!;
  };
  runSqliteWorker(scope, {
    locks: {
      request: async (_name: string, _options: object, run: () => unknown) => run(),
    } as never,
    openReplica: async (options) => (replica = await openReplicaOnSqlite(api, options)),
  });
  scope.onmessage?.({ data: { type: "start", lockName: "l", poolDirectory: "/root/u/w" } });
  await event(firstEvent);
  return {
    event,
    call: (method: string, args: unknown[]) =>
      scope.onmessage?.({ data: { type: "call", id: 1, method, args } }),
    replica: () => replica!,
  };
}

const rowsRead = [[{ table: "issues", id: "1" }]];

describe("a replica found corrupt while open is rebuilt", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("rebuilds it before reporting, hands over the queue and drafts, and the next open works", async () => {
    const pool = await poolWithUnsyncedWork();
    const worker = await runWorker(pool.api);
    pool.state.failure = { matches: /FROM rows/, resultCode: 11 };

    worker.call("getRows", rowsRead);
    const failed = await worker.event("failed");

    expect(pool.wipeFiles).toHaveBeenCalledTimes(1);
    expect(damagedCopies()).toHaveLength(1);
    expect(rescueFiles()).toEqual([]);
    expect(failed.queue).toMatchObject({ outbox: [queued], docDrafts: [unsyncedDraft] });

    const next = await openReplicaOnSqlite(pool.api, { poolDirectory: "/root/u/w" });
    await expect(next.store.getRows(rowsRead[0]!)).resolves.toMatchObject({ rows: [null] });
    expect(await next.store.listOutbox()).toEqual([queued]);
    expect(await next.store.listOfflineDrafts()).toEqual([unsyncedDraft]);
  });

  it("keeps the file and still hands over the queue when the copy cannot be written", async () => {
    const pool = await poolWithUnsyncedWork();
    const worker = await runWorker(pool.api);
    kept = fakeOpfs({ refuse: /replica-damaged/ });
    pool.state.failure = { matches: /FROM rows/, resultCode: 11 };

    worker.call("getRows", rowsRead);
    const failed = await worker.event("failed");

    expect(pool.wipeFiles).not.toHaveBeenCalled();
    expect(failed.queue).toMatchObject({ outbox: [queued] });
  });

  it("reports a failed open with the queue when there is no room for the copy", async () => {
    const pool = await poolWithUnsyncedWork();
    kept = fakeOpfs({ refuse: /replica-damaged/ });
    pool.state.failure = { matches: /user_version/, resultCode: 11 };

    const worker = await runWorker(pool.api, "failed");
    const failed = await worker.event("failed");

    expect(failed.error).toMatchObject({ name: "CorruptReplicaError" });
    expect(failed.queue).toMatchObject({ outbox: [queued], docDrafts: [unsyncedDraft] });
  });

  it("says so when the rebuilt replica lost something", async () => {
    const pool = await poolWithUnsyncedWork();
    pool.state.failure = { matches: /user_version|FROM outbox/, resultCode: 11 };

    const worker = await runWorker(pool.api);

    await expect(worker.event("ready")).resolves.toMatchObject({ unrecovered: true });
  });

  it("does not rebuild a replica whose disk is full", async () => {
    const pool = await poolWithUnsyncedWork();
    const worker = await runWorker(pool.api);
    pool.state.failure = { matches: /FROM rows/, resultCode: 13 };

    worker.call("getRows", rowsRead);
    await worker.event("failed");

    expect(pool.wipeFiles).not.toHaveBeenCalled();
    expect(keptPaths()).toEqual([]);
  });

  it("does not rebuild on an error that only fails the call", async () => {
    const pool = await poolWithUnsyncedWork();
    const worker = await runWorker(pool.api);
    pool.state.failure = { matches: /FROM rows/, resultCode: 10 };

    worker.call("getRows", rowsRead);
    await expect(worker.event("result")).resolves.toMatchObject({ ok: false });

    expect(pool.wipeFiles).not.toHaveBeenCalled();
    expect(keptPaths()).toEqual([]);
  });
});
