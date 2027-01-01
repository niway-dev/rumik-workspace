import { createSyncEngine } from "@rumik/application/sync";
import { TransportError, type ISyncTransport, type LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { describe, expect, it, vi } from "vitest";
import { createIssueWrites, type CreateIssueWritesInput } from "../issue-writes";

const issue = (id: string, data: Record<string, unknown> = {}): LocalRow => ({
  table: "issues",
  id,
  scopeKey: "team:a",
  rev: 1,
  data: { id, scopeKey: "team:a", rev: 1, labelIds: [], statusId: "todo", priority: 0, ...data },
});

const statusRows: LocalRow[] = [
  {
    table: "statuses",
    id: "done",
    scopeKey: "team:a",
    rev: 1,
    data: { id: "done", category: "completed" },
  },
];

async function replica(rows: LocalRow[]) {
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: ["team:a"] });
  await store.applyBatch({
    upserts: rows,
    deletes: [],
    cursor: { scopeKey: "team:a", seq: 1 },
  });
  return store;
}

function writesOver(store: MemoryLocalStore, engine: CreateIssueWritesInput["engine"]) {
  let id = 0;
  return createIssueWrites({
    engine,
    store,
    draft: { appendCreate: vi.fn(), appendUpdate: vi.fn() },
    server: {
      moveIssue: vi.fn(),
      takeIssue: vi.fn(async () => ({ taken: true as const })),
    },
    workspaceId: "w1",
    teamId: "a",
    scopeKey: "team:a",
    defaultStatusId: "todo",
    statusRows,
    newId: () => `op${++id}`,
    now: () => 500,
  });
}

async function fake(rows: LocalRow[]) {
  const store = await replica(rows);
  const engine = { write: vi.fn<CreateIssueWritesInput["engine"]["write"]>(async () => {}) };
  return { store, engine, writes: writesOver(store, engine) };
}

const many = (count: number) => Array.from({ length: count }, (_, index) => issue(`i${index}`));

describe("bulk issue writes", () => {
  it("sends 51 issues as two items with every id and its optimistic row", async () => {
    const rows = many(51);
    const { engine, writes } = await fake(rows);

    const result = await writes.updateIssues(
      rows.map((row) => row.id),
      { statusId: "done" },
    );

    expect(result.queued).toHaveLength(51);
    const calls = engine.write.mock.calls.map(([call]) => call);
    expect(calls.map((call) => (call.args.issueIds as string[]).length)).toEqual([50, 1]);
    expect(calls[0]).toMatchObject({
      fn: "issues:updateIssues",
      args: { workspaceId: "w1", patch: { statusId: "done" } },
      scopeKey: "team:a",
    });
    expect(calls[1]!.optimisticRows![0]!.data).toMatchObject({
      statusId: "done",
      completedAt: 500,
    });
  });

  it("adds and removes labels per row and leaves the others and unchanged rows alone", async () => {
    const { engine, writes } = await fake([
      issue("one", { labelIds: ["ui"] }),
      issue("two", { labelIds: ["api", "bug"] }),
    ]);

    await writes.updateIssues(["one", "two"], { addLabelIds: ["bug"] });
    await writes.updateIssues(["one", "two"], { removeLabelIds: ["api"] });

    const [added, removed] = engine.write.mock.calls.map(([call]) => call);
    expect(added!.args.issueIds).toEqual(["one", "two"]);
    expect(added!.optimisticRows!.map((row) => [row.id, row.data.labelIds])).toEqual([
      ["one", ["ui", "bug"]],
    ]);
    expect(removed!.optimisticRows!.map((row) => [row.id, row.data.labelIds])).toEqual([
      ["two", ["bug"]],
    ]);
  });

  it("skips archived and trashed rows", async () => {
    const { writes } = await fake([
      issue("live"),
      issue("archived", { archivedAt: 1 }),
      issue("trashed", { archivedAt: 1, deletedAt: 1 }),
    ]);

    const ids = ["live", "archived", "trashed", "gone"];
    const updated = await writes.updateIssues(ids, { priority: 1 });
    const archived = await writes.archiveIssues(ids);

    for (const result of [updated, archived]) {
      expect(result.queued).toEqual(["live"]);
      expect(result.skipped).toEqual(["archived", "trashed"]);
      expect(result.failed).toEqual([{ id: "gone", ok: false, reason: "missing-issue" }]);
    }
  });
});

function server() {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const state = { online: true, refuse: (_args: Record<string, unknown>) => false };
  const transport: ISyncTransport = {
    pull: async ({ clientAccessVersion }) => ({
      kind: "ok",
      accessVersion: clientAccessVersion,
      scopes: [],
    }),
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async ({ rootId }) => ({
      kind: "ok",
      asOfSeq: 1,
      row: issue(rootId).data as { id: string; scopeKey: string; rev: number },
    }),
    query: async () => null,
    call: async (fn, args) => {
      calls.push({ fn, args });
      if (state.refuse(args)) throw new TransportError("FORBIDDEN", "No write access");
      return null;
    },
    isOnline: () => state.online,
    watchHeads: () => () => {},
  };
  return { calls, state, transport };
}

async function live(rows: LocalRow[]) {
  const store = await replica(rows);
  const remote = server();
  const engine = createSyncEngine({ store, transport: remote.transport, now: () => 500 });
  return { store, engine, ...remote, writes: writesOver(store, engine) };
}

describe("bulk issue writes through the engine", () => {
  it("shows an offline edit and delete at once and pushes them in order", async () => {
    const h = await live(many(3));
    h.state.online = false;

    await h.writes.updateIssues(["i0", "i1", "i2"], { priority: 2 });
    await h.writes.deleteIssues(["i0", "i1", "i2"]);

    expect((await h.store.getRow("issues", "i1"))?.data).toMatchObject({
      priority: 2,
      deletedAt: 500,
    });
    expect(h.calls).toEqual([]);

    h.state.online = true;
    await h.engine.syncOnce();

    expect(h.calls.map((call) => [call.fn, call.args.operationId])).toEqual([
      ["issues:updateIssues", "op1"],
      ["issues:deleteIssues", "op2"],
    ]);
    expect(await h.store.listOutbox()).toEqual([]);
  });

  it("undoes only the rows of a refused chunk", async () => {
    const h = await live(many(51));
    h.state.refuse = (args) => (args.issueIds as string[]).includes("i50");

    await h.writes.updateIssues(
      many(51).map((row) => row.id),
      { priority: 3 },
    );
    await h.engine.syncOnce();

    expect((await h.store.getRow("issues", "i0"))?.data.priority).toBe(3);
    expect((await h.store.getRow("issues", "i49"))?.data.priority).toBe(3);
    expect((await h.store.getRow("issues", "i50"))?.data.priority).toBe(0);
    expect((await h.store.listRejected()).map((item) => item.args.issueIds)).toEqual([["i50"]]);
  });

  it("deletes 50 issues and undoes it with one write each", async () => {
    const h = await live(many(50));
    const ids = many(50).map((row) => row.id);
    const write = vi.spyOn(h.engine, "write");

    const start = performance.now();
    await h.writes.deleteIssues(ids);
    const deleted = performance.now();
    await h.writes.restoreIssues(ids);
    const restored = performance.now();
    await h.engine.syncOnce();

    console.info(
      `delete 50: ${(deleted - start).toFixed(1)} ms, undo: ${(restored - deleted).toFixed(1)} ms`,
    );
    expect(write).toHaveBeenCalledTimes(2);
    const rows = await h.store.listRows("issues");
    expect(rows).toHaveLength(50);
    expect(rows.filter((row) => row.data.deletedAt !== undefined)).toEqual([]);
    expect(await h.store.listRejected()).toEqual([]);
  });
});
