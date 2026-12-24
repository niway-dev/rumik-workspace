import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { AccountFooter, SIGN_OUT_FAILED, unsyncedWarning } from "../account-footer";

function setup(
  pending: number,
  onSignOut: () => Promise<void> = async () => {},
  store = new MemoryLocalStore(),
) {
  const clear = vi.spyOn(store, "clear");
  // The real engine returns the same object until its status changes; a new one per call would loop.
  const status = { state: "idle", pending, rejected: 0, skippedOps: 0, lastSyncedAt: null };
  const engine = {
    subscribe: () => () => {},
    getStatus: () => status,
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const signOut = vi.fn(onSignOut);
  render(
    <SyncContextProvider engine={engine} store={store}>
      <AccountFooter email="ana@example.com" onSignOut={signOut} />
    </SyncContextProvider>,
  );
  return { signOut, clear };
}

afterEach(() => vi.restoreAllMocks());

describe("sign out", () => {
  it("signs out straight away when nothing is waiting", async () => {
    const { signOut } = setup(0);
    const confirm = vi.spyOn(window, "confirm");
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await act(async () => {});
    expect(confirm).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("asks first when changes are waiting, and keeps everything when the member declines", async () => {
    const { signOut, clear } = setup(2);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(confirm).toHaveBeenCalledWith(unsyncedWarning(2));
    expect(signOut).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });

  it("signs out after the member confirms losing the waiting changes", async () => {
    const { signOut } = setup(1);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await act(async () => {});
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("tells the member when signing out failed", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    setup(0, async () => {
      throw new TypeError("Failed to fetch");
    });
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await act(async () => {});
    expect(alert).toHaveBeenCalledWith(SIGN_OUT_FAILED);
  });

  it("asks first when a doc draft is only on this device", async () => {
    const store = new MemoryLocalStore();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: {},
      draftContent: {},
      updatedAt: 1,
    });
    const { signOut } = setup(0, async () => {}, store);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await act(async () => {});
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(confirm).toHaveBeenCalledWith(unsyncedWarning(0, 1));
    expect(signOut).not.toHaveBeenCalled();
  });

  it("asks first when the drafts of this device cannot be read", async () => {
    const store = new MemoryLocalStore();
    vi.spyOn(store, "listOfflineDrafts").mockRejectedValue(new Error("worker died"));
    const { signOut } = setup(0, async () => {}, store);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(signOut).not.toHaveBeenCalled();
  });

  it("words the warning for drafts, alone and with changes", () => {
    expect(unsyncedWarning(0, 1)).toBe(
      "1 doc draft is only on this device and will be lost. Sign out anyway?",
    );
    expect(unsyncedWarning(2, 2)).toBe(
      "2 changes have not synced and 2 doc drafts are only on this device. They will be lost. Sign out anyway?",
    );
  });

  it("words the warning for one change and for many", () => {
    expect(unsyncedWarning(1)).toMatch(/^1 change has not synced and will be lost/);
    expect(unsyncedWarning(3)).toMatch(/^3 changes have not synced and will be lost/);
  });
});
