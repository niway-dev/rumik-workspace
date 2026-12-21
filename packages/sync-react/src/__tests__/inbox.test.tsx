import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider, useInbox, useNotificationActions } from "../index";

const SCOPES = ["ws", "user:M", "team:T"];

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
): LocalRow => ({ table, id, scopeKey, rev: 1, data: { id, scopeKey, rev: 1, ...data } });

const notification = (
  id: string,
  data: Record<string, unknown> = {},
  scopeKey = "user:M",
): LocalRow =>
  row("notifications", id, scopeKey, {
    workspaceId: "w1",
    recipientMemberId: "M",
    actorMemberId: "B",
    kind: "assigned",
    bucket: "waiting",
    issueId: `issue-${id}`,
    teamId: "T",
    issueKey: "RMK-1",
    issueTitle: `Issue ${id}`,
    createdAt: 100,
    updatedAt: 100,
    ...data,
  });

const BASE_ROWS: LocalRow[] = [
  row("workspaces", "w1", "ws", { issuePrefix: "RMK", name: "Acme" }),
  row("members", "M", "ws", { displayName: "Me", status: "active" }),
  row("members", "B", "ws", { displayName: "Bob", status: "active" }),
  row("teams", "T", "ws", { key: "WEB", name: "Web" }),
];

function harness(
  seed: {
    rows?: LocalRow[];
    ready?: string[];
    scopes?: string[];
    selfRole?: "owner" | "admin" | "member";
  } = {},
) {
  const store = new MemoryLocalStore();
  const writes: {
    fn: string;
    args: Record<string, unknown>;
    scopeKey: string;
    operationId: string;
    optimistic?: LocalRow;
  }[] = [];
  let opCounter = 0;
  const listeners = new Set<() => void>();
  let failWrite = false;
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    write: async (input: {
      fn: string;
      args: Record<string, unknown>;
      scopeKey: string;
      operationId?: string;
      optimistic?: LocalRow;
    }) => {
      if (failWrite) throw new Error("enqueue failed");
      opCounter += 1;
      const operationId = input.operationId ?? `op-${opCounter}`;
      writes.push({ ...input, operationId });
      await store.enqueue(
        {
          operationId,
          fn: input.fn,
          args: { ...input.args, operationId },
          scopeKey: input.scopeKey,
          createdAt: 0,
          attempts: 0,
        },
        input.optimistic,
      );
      if (input.optimistic !== undefined) {
        await store.applyBatch({ upserts: [input.optimistic], deletes: [] });
      }
      listeners.forEach((listener) => listener());
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const seedStore = async (rows = seed.rows ?? []) => {
    const scopes = seed.scopes ?? SCOPES;
    const baseRows = BASE_ROWS.map((entry) =>
      entry.id === "M" && seed.selfRole !== undefined
        ? { ...entry, data: { ...entry.data, role: seed.selfRole } }
        : entry,
    );
    await store.setAccessState({ accessVersion: 1, scopes });
    await store.applyBatch({ upserts: [...baseRows, ...rows], deletes: [] });
    for (const scope of seed.ready ?? scopes) {
      await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: scope, seq: 1 } });
    }
    listeners.forEach((listener) => listener());
  };
  const emit = () => act(async () => listeners.forEach((listener) => listener()));
  const setFailWrite = (value: boolean) => {
    failWrite = value;
  };
  return { store, writes, wrapper, seedStore, emit, setFailWrite };
}

describe("useInbox", () => {
  it("is not ready until the user scope has a cursor", async () => {
    const { wrapper, seedStore, store, emit } = harness({ ready: ["ws"] });
    await seedStore([notification("n1")]);
    const { result } = renderHook(() => useInbox(), { wrapper });
    await act(async () => {});
    expect(result.current.ready).toBe(false);
    expect(result.current.items).toEqual([]);
    // The cursor arrives and the reader refreshes through the engine listeners.
    await store.applyBatch({
      upserts: [],
      deletes: [],
      cursor: { scopeKey: "user:M", seq: 1 },
    });
    await emit();
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.items).toHaveLength(1);
  });

  it("lists live notifications newest first, with actor, key and team resolved", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore([
      notification("old", { createdAt: 100 }),
      notification("read", {
        kind: "commented",
        bucket: "subscribed",
        createdAt: 200,
        readAt: 250,
        actorAgentName: undefined,
      }),
      notification("archived", { createdAt: 300, archivedAt: 350 }),
      notification("agent", {
        kind: "agent_lease",
        createdAt: 150,
        actorMemberId: "M",
        actorAgentName: "Builder",
      }),
      notification("elsewhere", { createdAt: 400 }, "user:OTHER"),
    ]);
    const { result } = renderHook(() => useInbox(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.items.map((item) => item.id)).toEqual(["read", "agent", "old"]);
    const read = result.current.items[0]!;
    expect(read).toMatchObject({
      kind: "commented",
      bucket: "subscribed",
      actorName: "Bob",
      teamKey: "WEB",
      issueKey: "RMK-1",
      issueTitle: "Issue read",
      readAt: 250,
    });
    expect(result.current.items[1]).toMatchObject({
      kind: "agent_lease",
      actorName: "Builder",
      actorAgentName: "Builder",
    });
  });

  it("hides notifications for a team the member can no longer read, while an admin still sees them", async () => {
    const owner = harness({ scopes: ["ws", "user:M"], rows: [notification("lost")] });
    const memberInbox = renderHook(() => useInbox(), { wrapper: owner.wrapper });
    await owner.seedStore();
    await waitFor(() => expect(memberInbox.result.current.ready).toBe(true));
    expect(memberInbox.result.current.items).toEqual([]);
    expect(memberInbox.result.current.unreadCount).toBe(0);

    const admin = harness({
      scopes: ["ws", "user:M"],
      selfRole: "admin",
      rows: [notification("kept")],
    });
    const adminInbox = renderHook(() => useInbox(), { wrapper: admin.wrapper });
    await admin.seedStore();
    await waitFor(() => expect(adminInbox.result.current.ready).toBe(true));
    expect(adminInbox.result.current.items.map((item) => item.id)).toEqual(["kept"]);
  });

  it("counts unread and splits the Home slices by bucket", async () => {
    const { wrapper, seedStore } = harness();
    await seedStore([
      notification("wait1", { bucket: "waiting", createdAt: 300 }),
      notification("wait-read", { bucket: "waiting", createdAt: 350, readAt: 360 }),
      notification("wait-archived", { bucket: "waiting", createdAt: 400, archivedAt: 450 }),
      notification("sub1", { kind: "status_changed", bucket: "subscribed", createdAt: 200 }),
      notification("sub2", { kind: "commented", bucket: "subscribed", createdAt: 100 }),
    ]);
    const { result } = renderHook(() => useInbox(), { wrapper });
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.unreadCount).toBe(3);
    expect(result.current.waitingOnYou.map((item) => item.id)).toEqual(["wait1"]);
    expect(result.current.subscribed.map((item) => item.id)).toEqual(["sub1", "sub2"]);
  });
});

describe("useNotificationActions", () => {
  it("marks one read and unread with optimistic rows and queued mutations", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    await seedStore([notification("n1", { readAt: undefined })]);
    const inbox = renderHook(() => useInbox(), { wrapper });
    const { result } = renderHook(() => useNotificationActions(), { wrapper });
    await waitFor(() => expect(inbox.result.current.ready).toBe(true));

    await act(async () => {
      await result.current.markRead("n1");
    });
    expect(writes[0]).toMatchObject({
      fn: "notifications:markRead",
      args: { workspaceId: "w1", notificationId: "n1" },
      scopeKey: "user:M",
    });
    expect((await store.getRow("notifications", "n1"))?.data.readAt).toEqual(expect.any(Number));
    await waitFor(() => expect(inbox.result.current.unreadCount).toBe(0));

    await act(async () => {
      await result.current.markUnread("n1");
    });
    expect(writes[1]).toMatchObject({
      fn: "notifications:markUnread",
      args: { workspaceId: "w1", notificationId: "n1" },
    });
    expect((await store.getRow("notifications", "n1"))?.data.readAt).toBeUndefined();
    await waitFor(() => expect(inbox.result.current.unreadCount).toBe(1));
  });

  it("archives a notification and refuses a missing or archived one", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    await seedStore([notification("n1"), notification("gone", { archivedAt: 5 })]);
    const inbox = renderHook(() => useInbox(), { wrapper });
    const { result } = renderHook(() => useNotificationActions(), { wrapper });
    await waitFor(() => expect(inbox.result.current.ready).toBe(true));

    await act(async () => {
      await result.current.archiveNotification("n1");
    });
    expect(writes[0]).toMatchObject({
      fn: "notifications:archiveNotification",
      args: { workspaceId: "w1", notificationId: "n1" },
    });
    expect((await store.getRow("notifications", "n1"))?.data.archivedAt).toEqual(
      expect.any(Number),
    );
    await waitFor(() => expect(inbox.result.current.items.map((item) => item.id)).toEqual([]));
    await act(async () => {
      await expect(result.current.archiveNotification("gone")).rejects.toThrow(/no longer/);
      await expect(result.current.markRead("missing")).rejects.toThrow(/no longer/);
    });
  });

  it("marks every unread notification read with one mutation and optimistic rows", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    await seedStore([
      notification("a", { createdAt: 100 }),
      notification("b", { createdAt: 200 }),
      notification("read", { createdAt: 300, readAt: 310 }),
      notification("archived", { createdAt: 400, archivedAt: 410 }),
    ]);
    const inbox = renderHook(() => useInbox(), { wrapper });
    const { result } = renderHook(() => useNotificationActions(), { wrapper });
    await waitFor(() => expect(inbox.result.current.ready).toBe(true));

    await act(async () => {
      await result.current.markAllRead();
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      fn: "notifications:markAllRead",
      args: {
        workspaceId: "w1",
        notificationIds: expect.arrayContaining(["a", "b"]),
      },
      scopeKey: "user:M",
    });
    expect((await store.getRow("notifications", "a"))?.data.readAt).toEqual(expect.any(Number));
    expect((await store.getRow("notifications", "b"))?.data.readAt).toEqual(expect.any(Number));
    await waitFor(() => expect(inbox.result.current.unreadCount).toBe(0));

    // Nothing unread left: a second call queues no mutation.
    await act(async () => {
      await result.current.markAllRead();
    });
    expect(writes).toHaveLength(1);
  });

  it("splits a large markAllRead into bounded chunks of 100 ids", async () => {
    const { wrapper, seedStore, writes, store } = harness();
    const rows = Array.from({ length: 150 }, (_, index) =>
      notification(`n${index}`, { createdAt: index, issueId: `issue-${index}` }),
    );
    await seedStore(rows);
    const inbox = renderHook(() => useInbox(), { wrapper });
    const { result } = renderHook(() => useNotificationActions(), { wrapper });
    await waitFor(() => expect(inbox.result.current.ready).toBe(true));
    await act(async () => {
      await result.current.markAllRead();
    });
    expect(writes).toHaveLength(2);
    expect(writes.map((write) => (write.args.notificationIds as string[]).length)).toEqual([
      100, 50,
    ]);
    expect(
      (await store.listRows("notifications")).every((row) => typeof row.data.readAt === "number"),
    ).toBe(true);
    await waitFor(() => expect(inbox.result.current.unreadCount).toBe(0));
  });

  it("does not show mark all read optimistically when the outbox write fails", async () => {
    const { wrapper, seedStore, writes, store, setFailWrite } = harness();
    await seedStore([notification("a", { createdAt: 100 })]);
    const inbox = renderHook(() => useInbox(), { wrapper });
    const { result } = renderHook(() => useNotificationActions(), { wrapper });
    await waitFor(() => expect(inbox.result.current.ready).toBe(true));
    setFailWrite(true);
    await act(async () => {
      await expect(result.current.markAllRead()).rejects.toThrow(/enqueue failed/);
    });
    expect(writes).toHaveLength(0);
    expect((await store.getRow("notifications", "a"))?.data.readAt).toBeUndefined();
    await waitFor(() => expect(inbox.result.current.unreadCount).toBe(1));
  });
});
