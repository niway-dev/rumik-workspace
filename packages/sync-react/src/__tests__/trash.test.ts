import { describe, expect, it, vi } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import type { TrashItem } from "@rumik/domain/scope";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { createIssueTrashWrites, type CreateIssueTrashWritesInput } from "../issue-writes";
import {
  DEFAULT_TRASH_MESSAGES,
  DEFAULT_TRASH_PURGE_MESSAGES,
  createTrashActions,
  createTrashPurge,
  readTrash,
  type CreateTrashActionsInput,
  type CreateTrashPurgeInput,
} from "../trash";

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown> = {},
): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, scopeKey, rev: 1, ...data } });

async function replica(rows: LocalRow[], scopes = ["ws", "user:me", "team:a", "team:b"]) {
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes });
  for (const scopeKey of scopes) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq: 1 } });
  }
  await store.applyBatch({ upserts: rows, deletes: [] });
  return store;
}

const workspaceRows = [
  row("workspaces", "w1", "ws", { issuePrefix: "RUM" }),
  row("teams", "a", "ws", { name: "Core", key: "CORE" }),
  row("teams", "b", "ws", { name: "Ops", key: "OPS" }),
  // The viewer is in team a only; team b is readable (an admin's view) but not writable.
  row("teamMembers", "tm1", "ws", { teamId: "a", memberId: "me" }),
  row("teamMembers", "tm2", "ws", { teamId: "b", memberId: "other" }),
];

describe("readTrash", () => {
  it("lists archived and deleted issues and docs, never another member's private ones", async () => {
    const store = await replica([
      ...workspaceRows,
      row("issues", "live", "team:a", { number: 1, title: "Live" }),
      row("issues", "arch", "team:a", { number: 2, title: "Archived", archivedAt: 10 }),
      row("issues", "del", "team:b", { number: 3, title: "Gone", archivedAt: 20, deletedAt: 20 }),
      row("docs", "mine", "user:me", { number: 4, title: "My notes", deletedAt: 30 }),
      row("docs", "theirs", "user:other", { number: 5, title: "Theirs", deletedAt: 30 }),
      row("docs", "shared", "ws", { number: 6, title: "Spec", archivedAt: 40 }),
    ]);

    const snapshot = await readTrash(store);

    expect(snapshot.state).toBe("ready");
    if (snapshot.state !== "ready") return;
    expect(snapshot.complete).toBe(true);
    const byId = new Map(snapshot.items.map((item) => [item.id, item]));
    expect([...byId.keys()].sort()).toEqual(["arch", "del", "mine", "shared"]);
    expect(byId.get("arch")).toMatchObject({
      kind: "issue",
      key: "RUM-2",
      where: "Core",
      writable: true,
      private: false,
      archivedAt: 10,
    });
    expect(byId.get("arch")?.deletedAt).toBeUndefined();
    expect(byId.get("del")).toMatchObject({ where: "Ops", writable: false, deletedAt: 20 });
    expect(byId.get("mine")).toMatchObject({ kind: "doc", private: true, writable: true });
    expect(byId.get("shared")).toMatchObject({ private: false, writable: true });
  });

  it("is syncing until the workspace and private scopes landed, incomplete until all did", async () => {
    const store = new MemoryLocalStore();
    expect(await readTrash(store)).toEqual({ state: "syncing" });

    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:me", "team:a"] });
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "ws", seq: 1 } });
    expect(await readTrash(store)).toEqual({ state: "syncing" });

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "user:me", seq: 1 } });
    expect(await readTrash(store)).toMatchObject({ state: "ready", complete: false });
  });
});

describe("readTrash purgeable", () => {
  const trashed = [
    row("issues", "ws-del", "ws", { number: 1, archivedAt: 1, deletedAt: 1 }),
    row("issues", "mine-team", "team:a", { number: 2, archivedAt: 1, deletedAt: 1 }),
    row("issues", "other-team", "team:b", { number: 3, archivedAt: 1, deletedAt: 1 }),
    row("issues", "arch", "ws", { number: 4, archivedAt: 1 }),
    row("docs", "private", "user:me", { number: 5, archivedAt: 1, deletedAt: 1 }),
    row("docs", "private-arch", "user:me", { number: 6, archivedAt: 1 }),
  ];
  const purgeable = async (role: string | undefined) => {
    const store = await replica([
      ...workspaceRows,
      ...(role ? [row("members", "me", "ws", { role })] : []),
      // Another member's admin role must not count for the viewer.
      row("members", "other", "ws", { role: "owner" }),
      ...trashed,
    ]);
    const snapshot = await readTrash(store);
    if (snapshot.state !== "ready") throw new Error("not ready");
    return snapshot.items
      .filter((item) => item.purgeable)
      .map((item) => item.id)
      .sort();
  };

  it.each(["owner", "admin"])("lets an %s delete what they can write", async (role) => {
    expect(await purgeable(role)).toEqual(["mine-team", "private", "ws-del"]);
  });

  it.each(["member", undefined])("limits a %s to their own private docs", async (role) => {
    expect(await purgeable(role)).toEqual(["private"]);
  });
});

describe("createTrashPurge", () => {
  const item = (kind: TrashItem["kind"], id: string): TrashItem => ({
    kind,
    id,
    title: id,
    key: `K-${id}`,
    where: "Workspace",
    scopeKey: "ws",
    private: false,
    archivedAt: 1,
    deletedAt: 1,
    writable: true,
    purgeable: true,
  });

  async function harness(overrides: Partial<CreateTrashPurgeInput> = {}) {
    const store = await replica([]);
    const engine = { syncOnce: vi.fn<CreateTrashPurgeInput["engine"]["syncOnce"]>(async () => {}) };
    const server = {
      purgeIssues: vi.fn<CreateTrashPurgeInput["server"]["purgeIssues"]>(async () => null),
      purgeDoc: vi.fn<CreateTrashPurgeInput["server"]["purgeDoc"]>(async () => null),
    };
    let id = 0;
    const purge = createTrashPurge({
      engine,
      store,
      server,
      workspaceId: "w1",
      isOnline: () => true,
      describeError: (error) => (error as Error).message,
      messages: DEFAULT_TRASH_PURGE_MESSAGES,
      newId: () => `op${++id}`,
      ...overrides,
    });
    return { store, engine, server, purge };
  }

  it("sends issues in calls of 50 and docs one by one, live", async () => {
    const h = await harness();
    const issues = Array.from({ length: 51 }, (_, index) => item("issue", `i${index}`));

    const outcome = await h.purge([...issues, item("doc", "d1")]);

    expect(outcome).toEqual({ done: 52, failures: [] });
    expect(h.server.purgeIssues.mock.calls.map(([args]) => args.issueIds.length)).toEqual([50, 1]);
    expect(h.server.purgeDoc).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: "op3",
      docId: "d1",
    });
    expect(h.engine.syncOnce).toHaveBeenCalledTimes(1);
  });

  it("reports a refused call for each of its items and carries on", async () => {
    const h = await harness();
    h.server.purgeIssues.mockRejectedValueOnce(new Error("You cannot do this"));

    const outcome = await h.purge([item("issue", "i1"), item("issue", "i2"), item("doc", "d1")]);

    expect(outcome.done).toBe(1);
    expect(outcome.failures).toEqual([
      { kind: "issue", id: "i1", label: "K-i1 i1", reason: "You cannot do this" },
      { kind: "issue", id: "i2", label: "K-i2 i2", reason: "You cannot do this" },
    ]);
  });

  it("sends and queues nothing offline", async () => {
    const h = await harness({ isOnline: () => false });

    const outcome = await h.purge([item("issue", "i1"), item("doc", "d1")]);

    expect(outcome.done).toBe(0);
    expect(outcome.failures.map((failure) => failure.reason)).toEqual([
      DEFAULT_TRASH_PURGE_MESSAGES.offline,
      DEFAULT_TRASH_PURGE_MESSAGES.offline,
    ]);
    expect(h.server.purgeIssues).not.toHaveBeenCalled();
    expect(h.server.purgeDoc).not.toHaveBeenCalled();
    expect(h.engine.syncOnce).not.toHaveBeenCalled();
    expect(await h.store.listOutbox()).toEqual([]);
  });

  it("keeps a doc with an offline draft on this device", async () => {
    const h = await harness();
    await h.store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: {},
      draftContent: {},
      updatedAt: 1,
    });

    const outcome = await h.purge([item("doc", "d1")]);

    expect(outcome.failures).toMatchObject([{ reason: DEFAULT_TRASH_PURGE_MESSAGES.offlineDraft }]);
    expect(h.server.purgeDoc).not.toHaveBeenCalled();
  });
});

describe("issue trash writes", () => {
  const harness = async (rows: LocalRow[]) => {
    const store = await replica(rows);
    const engine = { write: vi.fn<CreateIssueTrashWritesInput["engine"]["write"]>(async () => {}) };
    let id = 0;
    const writes = createIssueTrashWrites({
      engine,
      store,
      workspaceId: "w1",
      newId: () => `op${++id}`,
      now: () => 500,
    });
    return { store, engine, writes };
  };
  const idsOf = (call: { args: Record<string, unknown> }) => call.args.issueIds as string[];

  it("sends one item per scope and per 50 ids, showing every row at once", async () => {
    const rows = [
      ...Array.from({ length: 51 }, (_, index) => row("issues", `a${index}`, "team:a")),
      row("issues", "b0", "team:b", { archivedAt: 7 }),
    ];
    const { engine, writes } = await harness(rows);

    const result = await writes.deleteIssues([...rows.map((r) => r.id), "a0"]);

    expect(result.queued).toHaveLength(52);
    expect(result.failed).toEqual([]);

    const calls = engine.write.mock.calls.map(([call]) => call);
    expect(calls.map((call) => [call.scopeKey, (call.args.issueIds as string[]).length])).toEqual([
      ["team:a", 50],
      ["team:a", 1],
      ["team:b", 1],
    ]);
    expect(new Set(calls.map((call) => call.operationId)).size).toBe(3);
    expect(calls[0]!.fn).toBe("issues:deleteIssues");
    expect(calls[0]!.optimisticRows).toHaveLength(50);
    expect(calls[0]!.optimisticRows![0]!.data).toMatchObject({
      archivedAt: 500,
      deletedAt: 500,
    });
    // An already archived issue keeps the day it was archived.
    expect(calls[2]!.optimisticRows![0]!.data).toMatchObject({
      archivedAt: 7,
      deletedAt: 500,
    });
  });

  it("restores archived and deleted rows and leaves live ones alone", async () => {
    const { engine, writes } = await harness([
      row("issues", "live", "team:a"),
      row("issues", "arch", "team:a", { archivedAt: 1 }),
      row("issues", "del", "team:a", { archivedAt: 2, deletedAt: 2 }),
    ]);

    await writes.restoreIssues(["live", "arch", "del"]);

    const call = engine.write.mock.calls[0]![0];
    expect(call.fn).toBe("issues:restoreIssues");
    expect(call.args.issueIds).toEqual(["arch", "del"]);
    for (const optimistic of call.optimisticRows!) {
      expect(optimistic.data.archivedAt).toBeUndefined();
      expect(optimistic.data.deletedAt).toBeUndefined();
    }
  });

  it("says so when none of the issues is on this device", async () => {
    const { engine, writes } = await harness([]);

    expect(await writes.deleteIssues(["nope"])).toEqual({
      queued: [],
      skipped: [],
      failed: [{ id: "nope", ok: false, reason: "missing-issue" }],
    });
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("queues a parent before its sub-issues, across items and scopes", async () => {
    const deleted = { archivedAt: 1, deletedAt: 1 };
    const { engine, writes } = await harness([
      ...Array.from({ length: 50 }, (_, index) =>
        row("issues", `c${index}`, "team:a", { ...deleted, parentIssueId: "parent" }),
      ),
      row("issues", "parent", "team:a", { ...deleted, parentIssueId: "root" }),
      row("issues", "root", "team:b", deleted),
    ]);
    const children = Array.from({ length: 50 }, (_, index) => `c${index}`);

    await writes.restoreIssues([...children, "parent", "root"]);

    const sent = engine.write.mock.calls.map(([call]) => idsOf(call));
    expect(sent.map((ids) => ids.length)).toEqual([1, 50, 1]);
    expect(sent[0]).toEqual(["root"]);
    expect(sent[1]![0]).toBe("parent");
  });

  it("reads each item's rows again right before writing it", async () => {
    const rows = Array.from({ length: 51 }, (_, index) => row("issues", `a${index}`, "team:a"));
    const { store, engine, writes } = await harness(rows);
    engine.write.mockImplementationOnce(async () => {
      // A local edit at the same rev lands while the first item is being written.
      await store.applyBatch({
        upserts: [row("issues", "a50", "team:a", { title: "Edited" })],
        deletes: [],
      });
    });

    await writes.deleteIssues(rows.map((r) => r.id));

    const second = engine.write.mock.calls[1]![0].optimisticRows!;
    expect(second[0]!.data).toMatchObject({ title: "Edited", deletedAt: 500 });
  });

  it("reports only what was not queued when a later item fails", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => row("issues", `a${index}`, "team:a"));
    const { engine, writes } = await harness(rows);
    const error = new Error("disk full");
    engine.write
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        throw error;
      });

    const result = await writes.deleteIssues(rows.map((r) => r.id));

    expect(result.queued).toEqual(rows.slice(0, 50).map((r) => r.id));
    expect(result.failed.map((failure) => failure.id)).toEqual(rows.slice(50).map((r) => r.id));
    expect(result.failed[0]).toMatchObject({ reason: "failed", error });
    // Nothing after the failed item is sent.
    expect(engine.write).toHaveBeenCalledTimes(2);
  });
});

describe("createTrashActions", () => {
  const item = (kind: TrashItem["kind"], id: string, title: string): TrashItem => ({
    kind,
    id,
    title,
    key: `K-${id}`,
    where: "Workspace",
    scopeKey: "ws",
    private: false,
    archivedAt: 1,
    writable: true,
    purgeable: false,
  });

  async function harness(overrides: Partial<CreateTrashActionsInput> = {}) {
    const store = await replica([row("issues", "i1", "ws", { archivedAt: 1 })]);
    const engine = {
      write: vi.fn<CreateTrashActionsInput["engine"]["write"]>(async () => {}),
      syncOnce: vi.fn<CreateTrashActionsInput["engine"]["syncOnce"]>(async () => {}),
    };
    const docs = {
      deleteDoc: vi.fn<CreateTrashActionsInput["docs"]["deleteDoc"]>(async () => null),
      restoreDoc: vi.fn<CreateTrashActionsInput["docs"]["restoreDoc"]>(async () => null),
    };
    const actions = createTrashActions({
      engine,
      store,
      docs,
      workspaceId: "w1",
      isOnline: () => true,
      describeError: (error) => (error as Error).message,
      messages: DEFAULT_TRASH_MESSAGES,
      ...overrides,
    });
    return { store, engine, docs, actions };
  }

  it("calls docs one by one and reports the ones that failed by name", async () => {
    const h = await harness();
    h.docs.restoreDoc.mockImplementation(async ({ docId }) => {
      if (docId === "d2") throw new Error("You cannot do this");
    });

    const outcome = await h.actions.restore([
      item("issue", "i1", "Issue"),
      item("doc", "d1", "First"),
      item("doc", "d2", "Second"),
      item("doc", "d3", "Third"),
    ]);

    expect(outcome.done).toBe(3);
    expect(outcome.failures).toEqual([
      { kind: "doc", id: "d2", label: "K-d2 Second", reason: "You cannot do this" },
    ]);
    expect(h.docs.restoreDoc).toHaveBeenCalledTimes(3);
    expect(h.engine.write).toHaveBeenCalledTimes(1);
    expect(h.engine.syncOnce).toHaveBeenCalledTimes(1);
  });

  it("refuses to delete a doc with an offline draft on this device", async () => {
    const h = await harness();
    await h.store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: {},
      draftContent: {},
      updatedAt: 1,
    });

    const outcome = await h.actions.delete([item("doc", "d1", "Draft"), item("doc", "d2", "Free")]);

    expect(outcome.done).toBe(1);
    expect(outcome.failures).toMatchObject([
      { id: "d1", reason: DEFAULT_TRASH_MESSAGES.offlineDraft },
    ]);
    expect(h.docs.deleteDoc).toHaveBeenCalledTimes(1);
    expect(h.docs.deleteDoc.mock.calls[0]![0]).toMatchObject({ docId: "d2", workspaceId: "w1" });
  });

  it("queues issues offline but tells the member docs need a connection", async () => {
    const h = await harness({ isOnline: () => false });

    const outcome = await h.actions.restore([
      item("issue", "i1", "Issue"),
      item("doc", "d1", "Doc"),
    ]);

    expect(outcome.done).toBe(1);
    expect(outcome.failures).toMatchObject([{ id: "d1", reason: DEFAULT_TRASH_MESSAGES.offline }]);
    expect(h.engine.write).toHaveBeenCalledTimes(1);
    expect(h.docs.restoreDoc).not.toHaveBeenCalled();
    expect(h.engine.syncOnce).not.toHaveBeenCalled();
  });

  it("fails only the issues that were not queued, in the member's words", async () => {
    const h = await harness({
      messages: { ...DEFAULT_TRASH_MESSAGES, missingIssue: "No está aquí.", offline: "Sin red." },
      isOnline: () => false,
    });

    const outcome = await h.actions.restore([
      item("issue", "i1", "Issue"),
      item("issue", "gone", "Gone"),
      item("doc", "d1", "Doc"),
    ]);

    expect(outcome.done).toBe(1);
    expect(outcome.failures.map((failure) => [failure.id, failure.reason])).toEqual([
      ["gone", "No está aquí."],
      ["d1", "Sin red."],
    ]);
  });
});
