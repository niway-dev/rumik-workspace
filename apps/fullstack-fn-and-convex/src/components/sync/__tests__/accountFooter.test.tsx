import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { AccountFooter, unsyncedWarning } from "../account-footer";

function setup(pending: number) {
  const store = new MemoryLocalStore();
  const order: string[] = [];
  const clear = store.clear.bind(store);
  store.clear = async () => {
    order.push("clear");
    await clear();
  };
  // The real engine returns the same object until its status changes; a new one per call would loop.
  const status = { state: "idle", pending, rejected: 0, skippedOps: 0, lastSyncedAt: null };
  const engine = {
    subscribe: () => () => {},
    getStatus: () => status,
    stop: () => order.push("stop"),
    idle: async () => {},
  } as unknown as SyncEngine;
  const onSignOut = vi.fn(() => order.push("signOut"));
  render(
    <SyncContextProvider engine={engine} store={store}>
      <AccountFooter email="ana@example.com" onSignOut={onSignOut} />
    </SyncContextProvider>,
  );
  return { order, onSignOut };
}

afterEach(() => vi.restoreAllMocks());

describe("sign out", () => {
  it("stops the engine, empties the replica, then signs out", async () => {
    const { order, onSignOut } = setup(0);
    const confirm = vi.spyOn(window, "confirm");
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await act(async () => {});
    expect(confirm).not.toHaveBeenCalled();
    expect(onSignOut).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["stop", "clear", "signOut"]);
  });

  it("asks first when changes are waiting, and keeps everything when the member declines", async () => {
    const { order, onSignOut } = setup(2);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(confirm).toHaveBeenCalledWith(unsyncedWarning(2));
    expect(onSignOut).not.toHaveBeenCalled();
    expect(order).toEqual([]);
  });

  it("signs out after the member confirms losing the waiting changes", async () => {
    const { order } = setup(1);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await act(async () => {});
    expect(order).toEqual(["stop", "clear", "signOut"]);
  });

  it("words the warning for one change and for many", () => {
    expect(unsyncedWarning(1)).toMatch(/^1 change has not synced and will be lost/);
    expect(unsyncedWarning(3)).toMatch(/^3 changes have not synced and will be lost/);
  });
});
