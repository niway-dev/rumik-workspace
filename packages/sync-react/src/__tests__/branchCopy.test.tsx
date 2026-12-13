import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  branchNameOf,
  copyIssueBranch,
  isCopyBranchShortcut,
  planBranchCopyMigration,
  SyncContextProvider,
  useAutoStartOnBranchCopy,
  type CopyBranchInput,
} from "../index";

const statuses = [
  { id: "backlog", category: "backlog", position: 0 },
  { id: "todo", category: "unstarted", position: 1 },
  { id: "doing", category: "started", position: 2 },
  { id: "done", category: "completed", position: 3 },
] as const;

function input(overrides: Partial<CopyBranchInput> = {}): CopyBranchInput {
  return {
    key: "RMK-12",
    title: "Sign in on desktop",
    labelNames: [],
    teamKey: "WEB",
    template: null,
    statusCategory: "backlog",
    statuses,
    autoStart: true,
    canWrite: true,
    start: vi.fn(async () => {}),
    ...overrides,
  };
}

let clipboard: string | null;
beforeEach(() => {
  clipboard = null;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        clipboard = text;
      },
    },
  });
  localStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe("isCopyBranchShortcut", () => {
  const base = {
    code: "Period",
    key: ">",
    shiftKey: true,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
  };
  it("matches Cmd+Shift+. and Ctrl+Shift+.", () => {
    expect(isCopyBranchShortcut({ ...base, metaKey: true })).toBe(true);
    expect(isCopyBranchShortcut({ ...base, ctrlKey: true })).toBe(true);
    expect(isCopyBranchShortcut({ ...base, ctrlKey: true, code: "", key: "." })).toBe(true);
  });
  it("rejects a missing modifier, no shift, or alt", () => {
    expect(isCopyBranchShortcut(base)).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, shiftKey: false })).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, altKey: true })).toBe(false);
    expect(isCopyBranchShortcut({ ...base, metaKey: true, code: "KeyA", key: "a" })).toBe(false);
  });
});

describe("branchNameOf", () => {
  it("uses the workspace template, the team key and the labels", () => {
    expect(branchNameOf(input())).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(branchNameOf(input({ labelNames: ["Bug"] }))).toBe("fix/rmk-12-sign-in-on-desktop");
    expect(branchNameOf(input({ template: "{team}/{KEY}-{slug}" }))).toBe(
      "web/RMK-12-sign-in-on-desktop",
    );
  });
  it("has no name for a draft issue", () => {
    expect(branchNameOf(input({ key: null }))).toBeNull();
  });
});

describe("copyIssueBranch", () => {
  it("copies the name and starts a backlog issue when the toggle is on and the caller can write", async () => {
    const start = vi.fn(async () => {});
    const result = await copyIssueBranch(input({ start }));
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(result).toEqual({ name: "feat/rmk-12-sign-in-on-desktop", started: true });
    expect(start).toHaveBeenCalledWith("doing");
  });

  it("starts an unstarted issue too", async () => {
    const start = vi.fn(async () => {});
    await copyIssueBranch(input({ statusCategory: "unstarted", start }));
    expect(start).toHaveBeenCalledWith("doing");
  });

  it.each(["started", "review", "completed", "canceled"] as const)(
    "never moves a %s issue",
    async (statusCategory) => {
      const start = vi.fn(async () => {});
      const result = await copyIssueBranch(input({ statusCategory, start }));
      expect(start).not.toHaveBeenCalled();
      expect(result.started).toBe(false);
      expect(clipboard).not.toBeNull();
    },
  );

  it("does not move the issue when the toggle is off", async () => {
    const start = vi.fn(async () => {});
    await copyIssueBranch(input({ autoStart: false, start }));
    expect(start).not.toHaveBeenCalled();
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
  });

  it("a read-only caller copies without error and without moving the issue", async () => {
    const start = vi.fn(async () => {});
    const result = await copyIssueBranch(input({ canWrite: false, start }));
    expect(start).not.toHaveBeenCalled();
    expect(result).toEqual({ name: "feat/rmk-12-sign-in-on-desktop", started: false });
  });

  it("keeps the copied name when the move fails and reports the error", async () => {
    const boom = new Error("offline");
    const result = await copyIssueBranch(
      input({
        start: async () => {
          throw boom;
        },
      }),
    );
    expect(clipboard).toBe("feat/rmk-12-sign-in-on-desktop");
    expect(result).toMatchObject({ started: false, startError: boom });
  });

  it("refuses a draft issue and copies nothing", async () => {
    await expect(copyIssueBranch(input({ key: null }))).rejects.toThrow(/draft/i);
    expect(clipboard).toBeNull();
  });

  it("falls back to the legacy copy when the async clipboard is refused", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async () => {
          throw new Error("denied");
        },
      },
    });
    const exec = vi.fn(() => true);
    document.execCommand = exec;
    await copyIssueBranch(input({ autoStart: false }));
    expect(exec).toHaveBeenCalledWith("copy");
  });
});

const KEY = "rumik.autoStartOnBranchCopy";

describe("planBranchCopyMigration", () => {
  const base = { scopeReady: true, synced: undefined, legacy: true, writePending: false };

  it("waits for the user scope", () => {
    expect(planBranchCopyMigration({ ...base, scopeReady: false })).toEqual({ action: "none" });
  });

  it("copies the old value only when the row has none", () => {
    expect(planBranchCopyMigration(base)).toEqual({ action: "push", value: true });
    expect(planBranchCopyMigration({ ...base, legacy: false })).toEqual({
      action: "push",
      value: false,
    });
  });

  it("never sends over a stored value, and asks to drop the key", () => {
    expect(planBranchCopyMigration({ ...base, synced: false })).toEqual({
      action: "clearLegacy",
    });
    expect(planBranchCopyMigration({ ...base, synced: true, legacy: false })).toEqual({
      action: "clearLegacy",
    });
  });

  it("keeps the key while a write is unconfirmed, and does nothing without a key", () => {
    expect(planBranchCopyMigration({ ...base, synced: true, writePending: true })).toEqual({
      action: "none",
    });
    expect(planBranchCopyMigration({ ...base, legacy: null })).toEqual({ action: "none" });
  });
});

function prefsHarness(
  options: { ready?: boolean; prefs?: Record<string, unknown> | null; tables?: string[] } = {},
) {
  const { ready = true, prefs = null, tables = ["memberPrefs"] } = options;
  const store = new MemoryLocalStore();
  const writes: { fn: string; args: Record<string, unknown>; scopeKey: string }[] = [];
  const listeners = new Set<() => void>();
  const tableListeners = new Set<(tables: readonly string[]) => void>();
  const emitTables = (changed: readonly string[]) => {
    tableListeners.forEach((listener) => listener(changed));
    listeners.forEach((listener) => listener());
  };
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeTables: (listener: (changed: readonly string[]) => void) => {
      tableListeners.add(listener);
      return () => tableListeners.delete(listener);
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
      operationId: string;
      optimistic?: LocalRow;
    }) => {
      writes.push({ fn: input.fn, args: input.args, scopeKey: input.scopeKey });
      await store.enqueue(
        {
          operationId: input.operationId,
          fn: input.fn,
          args: input.args,
          scopeKey: input.scopeKey,
          createdAt: 0,
          attempts: 0,
        },
        input.optimistic,
      );
      emitTables(input.optimistic ? ["$outbox", input.optimistic.table] : ["$outbox"]);
    },
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  const seed = async () => {
    await store.setAccessState({ accessVersion: 1, scopes: ["ws", "user:M"] });
    await store.applyBatch({
      upserts: [
        { table: "workspaces", id: "W", scopeKey: "ws", rev: 1, data: { id: "W" } },
        {
          table: "syncSchema",
          id: "user:M",
          scopeKey: "user:M",
          rev: 0,
          data: { tables },
        },
        ...(prefs === null
          ? []
          : [
              {
                table: "memberPrefs",
                id: "M",
                scopeKey: "user:M",
                rev: 1,
                data: { id: "M", memberId: "M", scopeKey: "user:M", rev: 1, ...prefs },
              },
            ]),
      ],
      deletes: [],
      cursor: ready ? { scopeKey: "user:M", seq: 1 } : undefined,
    });
  };
  return { store, writes, wrapper, seed, emitTables };
}

describe("useAutoStartOnBranchCopy", () => {
  it("copies the old localStorage value once the user scope is ready, then keeps the key", async () => {
    localStorage.setItem(KEY, "true");
    const { writes, wrapper, seed, store } = prefsHarness();
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      fn: "memberPrefs:updateMemberPrefs",
      args: expect.objectContaining({
        workspaceId: "W",
        autoStartOnBranchCopy: true,
        ifUnset: true,
      }),
      scopeKey: "user:M",
    });
    expect(result.current[0]).toBe(true);
    // The write is still queued: the synced row does not hold the value yet.
    expect(localStorage.getItem(KEY)).toBe("true");
    expect(await store.listOutbox()).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toHaveLength(1);
  });

  it("does not migrate while the scope has not yet taken this table's rows, then migrates as soon as syncSchema updates", async () => {
    localStorage.setItem(KEY, "false");
    const { store, writes, wrapper, seed, emitTables } = prefsHarness({ tables: ["issues"] });
    await seed();
    renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(writes).toHaveLength(0);
    expect(localStorage.getItem(KEY)).toBe("false");

    // Backfill finishes with zero memberPrefs rows: only syncSchema changes on the SQLite store.
    await store.applyBatch({
      upserts: [
        {
          table: "syncSchema",
          id: "user:M",
          scopeKey: "user:M",
          rev: 0,
          data: { tables: ["issues", "memberPrefs"] },
        },
      ],
      deletes: [],
    });
    act(() => emitTables(["syncSchema"]));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.args).toMatchObject({ autoStartOnBranchCopy: false, ifUnset: true });
  });

  it("a plain change does not send ifUnset", async () => {
    const { writes, wrapper, seed } = prefsHarness({ prefs: { pins: [] } });
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe(false));
    act(() => result.current[1](true));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]?.args).not.toHaveProperty("ifUnset");
  });

  it("does not migrate before the scope has a cursor", async () => {
    localStorage.setItem(KEY, "true");
    const { writes, wrapper, seed } = prefsHarness({ ready: false });
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(writes).toHaveLength(0);
    expect(localStorage.getItem(KEY)).toBe("true");
  });

  it("never overwrites a stored value and removes the key", async () => {
    localStorage.setItem(KEY, "true");
    const { writes, wrapper, seed } = prefsHarness({ prefs: { autoStartOnBranchCopy: false } });
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
    expect(writes).toHaveLength(0);
    expect(result.current[0]).toBe(false);
  });

  it("defaults to off, and a change writes the synced row optimistically", async () => {
    const { writes, wrapper, seed, store } = prefsHarness({ prefs: { pins: [] } });
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe(false));
    act(() => result.current[1](true));
    await waitFor(() => expect(result.current[0]).toBe(true));
    expect(writes).toHaveLength(1);
    expect(writes[0]?.args).toMatchObject({ workspaceId: "W", autoStartOnBranchCopy: true });
    expect(localStorage.getItem(KEY)).toBeNull();
    expect((await store.getRow("memberPrefs", "M"))?.data).toMatchObject({
      autoStartOnBranchCopy: true,
      pins: [],
    });
  });

  it("keeps a change on this device while the scope is not ready", async () => {
    const { writes, wrapper, seed } = prefsHarness({ ready: false });
    await seed();
    const { result } = renderHook(() => useAutoStartOnBranchCopy(), { wrapper });
    await waitFor(() => expect(result.current[0]).toBe(false));
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(localStorage.getItem(KEY)).toBe("true");
    expect(writes).toHaveLength(0);
  });
});
