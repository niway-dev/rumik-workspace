import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createSyncEngine } from "@rumik/application/sync";
import type { ISyncTransport } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  appendToOpenChangeset,
  DraftActionError,
  SyncContextProvider,
  useOpenChangeset,
  useReplicaDraft,
  type DraftServer,
} from "../index";

const USER_SCOPE = "user:m1";

function transport(): ISyncTransport {
  return {
    pull: async ({ clientAccessVersion }) => ({
      kind: "ok",
      accessVersion: clientAccessVersion,
      scopes: [],
    }),
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async () => {},
    isOnline: () => true,
    watchHeads: () => () => {},
  };
}

function server(overrides: Partial<DraftServer> = {}): DraftServer & {
  publishChangeset: ReturnType<typeof vi.fn>;
  discardChangeset: ReturnType<typeof vi.fn>;
} {
  return {
    isConnected: () => true,
    publishChangeset: vi.fn(async () => ({ ok: true })),
    discardChangeset: vi.fn(async () => ({ ok: true })),
    ...overrides,
  } as never;
}

/** A store that holds the member's `user:` scope, as the server grants it. */
async function warmStore() {
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: ["ws", USER_SCOPE] });
  await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: USER_SCOPE, seq: 0 } });
  return store;
}

function setup(store: MemoryLocalStore) {
  const engine = createSyncEngine({ store, transport: transport(), now: () => 10 });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { engine, wrapper };
}

const create = (issueId: string, title: string) => ({
  operationId: `op-${issueId}`,
  issueId,
  teamId: "t1",
  patch: { issueId, teamId: "t1", title },
});

describe("useReplicaDraft", () => {
  it("answers no scope while the user scope is warm but has no snapshot yet", async () => {
    const store = new MemoryLocalStore();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", USER_SCOPE] });
    const { wrapper } = setup(store);
    const { result } = renderHook(() => useReplicaDraft("w1", server()), { wrapper });
    await waitFor(() => expect(result.current).not.toBeUndefined());
    expect(result.current.userScope).toBeNull();
    await expect(result.current.appendCreate(create("i1", "x"))).rejects.toThrow(
      "Private drafts need a synced workspace.",
    );
  });

  it("answers no scope and no draft until the first sync stored an access state", async () => {
    const { wrapper } = setup(new MemoryLocalStore());
    const { result } = renderHook(() => useReplicaDraft("w1", server()), { wrapper });
    await waitFor(() => expect(result.current.userScope).toBeNull());
    expect(result.current.changeset).toBeNull();
    await expect(result.current.appendCreate(create("i1", "x"))).rejects.toThrow(
      "Private drafts need a synced workspace.",
    );
  });

  it("queues one createChangeset before the first op, then reuses the draft for the next", async () => {
    const store = await warmStore();
    const { engine, wrapper } = setup(store);
    const { result } = renderHook(() => useReplicaDraft("w1", server()), { wrapper });
    await waitFor(() => expect(result.current.userScope).toBe(USER_SCOPE));

    // Two quick appends must still find one draft: they run one at a time.
    await act(async () => {
      await Promise.all([
        result.current.appendCreate(create("i1", "First")),
        result.current.appendUpdate({
          issueId: "i2",
          teamId: "t1",
          baseRev: 3,
          patch: { title: "Renamed" },
        }),
      ]);
    });

    expect((await store.listOutbox()).map((item) => item.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
      "changesets:appendChangesetOp",
    ]);
    await waitFor(() => expect(result.current.changeset?.ops).toHaveLength(2));
    expect(result.current.changeset?.ops.map((op) => [op.seq, op.opType, op.baseRev])).toEqual([
      [1, "create", undefined],
      [2, "update", 3],
    ]);
    expect(engine.getStatus().pending).toBe(3);
  });

  it("drops a draft whose queued write the server refused", async () => {
    const store = await warmStore();
    const { wrapper } = setup(store);
    const { result } = renderHook(() => useReplicaDraft("w1", server()), { wrapper });
    await waitFor(() => expect(result.current.userScope).toBe(USER_SCOPE));
    await act(async () => {
      await result.current.appendCreate(create("i1", "First"));
    });
    await waitFor(() => expect(result.current.changeset).not.toBeNull());

    const [createItem] = await store.listOutbox();
    await act(async () => {
      await store.reject(createItem!, "VALIDATION", "bad name", 5);
    });
    // The engine tells the reader on its own events; a fresh mount reads the same rows.
    const { result: again } = renderHook(() => useOpenChangeset(), { wrapper });
    await waitFor(() => expect(again.current.changeset).toBeNull());
  });

  it("publishes only online and only once the outbox of the draft's scope is empty", async () => {
    const store = await warmStore();
    const { wrapper } = setup(store);
    const live = server();
    const { result, rerender } = renderHook(({ s }) => useReplicaDraft("w1", s), {
      wrapper,
      initialProps: { s: live as DraftServer },
    });
    await waitFor(() => expect(result.current.userScope).toBe(USER_SCOPE));
    await expect(result.current.publish()).rejects.toThrow("There is no open draft.");
    await act(async () => {
      await result.current.appendCreate(create("i1", "First"));
    });
    await waitFor(() => expect(result.current.changeset).not.toBeNull());

    // Still queued: the server does not know the changeset yet.
    await expect(result.current.publish()).rejects.toBeInstanceOf(DraftActionError);
    await expect(result.current.publish()).rejects.toThrow("still syncing");
    expect(live.publishChangeset).not.toHaveBeenCalled();

    for (const item of await store.listOutbox()) await store.removeOutbox(item.operationId);

    // Offline wins over the outbox check: a held mutation would fire on reconnect.
    rerender({ s: server({ isConnected: () => false }) });
    await expect(result.current.publish()).rejects.toThrow("You're offline");
    rerender({ s: live });

    await act(async () => {
      await result.current.publish();
    });
    expect(live.publishChangeset).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "w1", changesetId: expect.any(String) }),
    );
    await act(async () => {
      await result.current.discard();
    });
    expect(live.discardChangeset).toHaveBeenCalledTimes(1);
  });

  it("creates one file changeset per edited doc, reuses it on a second save, and keeps issue drafts separate", async () => {
    const store = await warmStore();
    const { engine } = setup(store);
    const target = { engine, store, workspaceId: "w1", userScope: USER_SCOPE };
    const fileOp = (docId: string, text: string) => ({
      opType: "update" as const,
      targetKind: "doc" as const,
      targetId: docId,
      targetScopeKey: "ws",
      baseRev: 1,
      patch: {
        contentJson: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        }),
      },
    });

    await appendToOpenChangeset(target, "op-d1-a", fileOp("d1", "First v1"), {
      source: "file",
      docId: "d1",
      name: "DOC-1 Launch plan",
    });
    await appendToOpenChangeset(target, "op-d2-a", fileOp("d2", "Second v1"), {
      source: "file",
      docId: "d2",
      name: "DOC-2 Runbook",
    });
    await appendToOpenChangeset(target, "op-d1-b", fileOp("d1", "First v2"), {
      source: "file",
      docId: "d1",
      name: "DOC-1 Launch plan",
    });
    await appendToOpenChangeset(target, "op-issue-1", {
      opType: "create",
      targetKind: "issue",
      targetId: "i1",
      targetScopeKey: "team:t1",
      patch: { issueId: "i1", teamId: "t1", title: "Issue draft" },
    });

    const changesets = await store.listRows("changesets", { scopeKey: USER_SCOPE });
    const ops = await store.listRows("changesetOps", { scopeKey: USER_SCOPE });
    const cs1 = changesets.find((row) => row.data.name === "DOC-1 Launch plan")!;
    const cs2 = changesets.find((row) => row.data.name === "DOC-2 Runbook")!;
    const csIssue = changesets.find((row) => row.id !== cs1.id && row.id !== cs2.id)!;
    expect(changesets).toHaveLength(3);
    expect(cs1.data.source).toBe("file");
    expect(cs2.data.source).toBe("file");
    expect(csIssue.data.source).toBe("app");
    expect(
      ops
        .filter((row) => row.data.changesetId === cs1.id)
        .map((row) => [row.data.targetId, row.data.seq]),
    ).toEqual([
      ["d1", 1],
      ["d1", 2],
    ]);
    expect(
      ops
        .filter((row) => row.data.changesetId === cs2.id)
        .map((row) => [row.data.targetId, row.data.seq]),
    ).toEqual([["d2", 1]]);
    expect(
      ops
        .filter((row) => row.data.changesetId === csIssue.id)
        .map((row) => [row.data.targetKind, row.data.targetId, row.data.seq]),
    ).toEqual([["issue", "i1", 1]]);
    expect((await store.listOutbox()).map((item) => item.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
      "changesets:appendChangesetOp",
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
    ]);
  });
});
