import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { SyncFooter } from "../sync-footer";

const base: SyncStatus = {
  state: "idle",
  pending: 0,
  rejected: 0,
  skippedOps: 0,
  lastSyncedAt: null,
};

/** An engine whose status the test sets; `dismissRejected` mirrors the real engine's notify. */
function setup(initial: SyncStatus = base) {
  let status = initial;
  const listeners = new Set<() => void>();
  const store = new MemoryLocalStore();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    stop: () => {},
    dismissRejected: vi.fn(async (operationId: string) => {
      await store.dismissRejected(operationId);
      status = { ...status, rejected: Math.max(0, status.rejected - 1) };
      listeners.forEach((listener) => listener());
    }),
  } as unknown as SyncEngine;
  const set = (next: Partial<SyncStatus>) => {
    status = { ...status, ...next };
    act(() => listeners.forEach((listener) => listener()));
  };
  const view = render(
    <SyncContextProvider engine={engine} store={store}>
      <SyncFooter />
    </SyncContextProvider>,
  );
  return { store, engine, set, view };
}

beforeEach(() => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
});
afterEach(() => vi.restoreAllMocks());

describe("sync footer states", () => {
  it("shows the four engine states", () => {
    const { set } = setup();
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    set({ state: "syncing" });
    expect(screen.getByRole("status")).toHaveTextContent("Syncing…");
    set({ state: "offline", pending: 2 });
    expect(screen.getByRole("status")).toHaveTextContent("Offline — 2 changes waiting");
    set({ state: "offline", pending: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("Offline — 1 change waiting");
    set({ state: "error", errorCode: "INTERNAL", pending: 0 });
    expect(screen.getByRole("status")).toHaveTextContent("Sync error");
  });

  it("shows Signed out as offline when the session ended", () => {
    const { set } = setup();
    set({ state: "error", errorCode: "UNAUTHENTICATED" });
    expect(screen.getByRole("status")).toHaveTextContent(/^Signed out$/);
    set({ state: "error", errorCode: "UNAUTHENTICATED", pending: 3 });
    expect(screen.getByRole("status")).toHaveTextContent("Signed out — 3 changes waiting");
  });

  it("lets rejected items override any state", () => {
    const { set } = setup();
    set({ state: "offline", pending: 3, rejected: 2 });
    expect(screen.getByRole("status")).toHaveTextContent("2 changes need attention");
    set({ state: "syncing", rejected: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("1 change needs attention");
    set({ state: "error", errorCode: "UNAUTHENTICATED", rejected: 1 });
    expect(screen.getByRole("status")).toHaveTextContent("1 change needs attention");
  });

  it("is not clickable unless something was rejected", () => {
    setup();
    expect(screen.queryByRole("button", { name: /attention/ })).not.toBeInTheDocument();
  });
});

describe("rejected drawer", () => {
  const rejectedItem = {
    operationId: "op-1",
    fn: "issues:createIssue",
    args: { workspaceId: "w1", title: "Fix the flaky login test", operationId: "op-1" },
    scopeKey: "team:t1",
    createdAt: 1,
    attempts: 0,
  };
  const editItem = {
    operationId: "op-2",
    fn: "issues:updateIssue",
    args: { issueId: "i1", patch: { title: "New title", priority: 2 }, operationId: "op-2" },
    scopeKey: "team:t1",
    createdAt: 2,
    attempts: 0,
  };

  async function withRejected() {
    const ctx = setup({ ...base, rejected: 2 });
    for (const [item, code, message] of [
      [rejectedItem, "ACCESS_LOST", "You lost access to this scope."],
      [editItem, "FORBIDDEN", "No write access"],
    ] as const) {
      await ctx.store.enqueue(item);
      await ctx.store.reject(item, code, message, 5);
    }
    // The engine notifies after a reject (its counts change); the reader re-reads then.
    ctx.set({});
    fireEvent.click(screen.getByRole("button", { name: /2 changes need attention/ }));
    await screen.findByRole("dialog");
    return ctx;
  }

  it("names each item, explains why it was rejected and shows what was typed", async () => {
    await withRejected();
    const dialog = screen.getByRole("dialog");
    await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(2));
    expect(within(dialog).getByText("Create issue")).toBeInTheDocument();
    expect(within(dialog).getByText("Edit issue")).toBeInTheDocument();
    expect(within(dialog).getByText("You lost access to this team.")).toBeInTheDocument();
    expect(within(dialog).getByText("You don't have permission to do that.")).toBeInTheDocument();
    expect(within(dialog).getByText(/Fix the flaky login test/)).toBeInTheDocument();
    expect(within(dialog).getByText(/New title/)).toBeInTheDocument();
  });

  it("copies the typed text with the Copy button", async () => {
    await withRejected();
    const dialog = screen.getByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getAllByRole("button", { name: "Copy" })).toHaveLength(2),
    );
    const [copyCreate] = within(dialog).getAllByRole("button", { name: "Copy" });
    fireEvent.click(copyCreate!);
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      expect.stringContaining("Fix the flaky login test"),
    );
  });

  it("dismisses an item through the engine", async () => {
    const { engine } = await withRejected();
    const dialog = screen.getByRole("dialog");
    await waitFor(() =>
      expect(within(dialog).getAllByRole("button", { name: "Dismiss" })).toHaveLength(2),
    );
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Dismiss" })[0]!);
    await waitFor(() => expect(engine.dismissRejected).toHaveBeenCalledWith("op-1"));
    await waitFor(() => expect(within(dialog).getAllByRole("listitem")).toHaveLength(1));
  });

  it("falls back to the fn string for an unknown function", async () => {
    const { store, set } = setup({ ...base, rejected: 1 });
    const item = { ...rejectedItem, operationId: "op-3", fn: "labels:rename" };
    await store.enqueue(item);
    await store.reject(item, "INTERNAL", "x", 1);
    set({});
    fireEvent.click(screen.getByRole("button", { name: /1 change needs attention/ }));
    expect(await screen.findByText("labels:rename")).toBeInTheDocument();
  });
});
