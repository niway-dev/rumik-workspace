import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { AccountActionsContext } from "../account-actions";
import { AccountMenu } from "../account-menu";

const DRAFT = {
  docId: "d1",
  scopeKey: "ws",
  baseBodyRev: 1,
  baseContent: {},
  draftContent: {},
  updatedAt: 1,
};

async function openMenu(store: MemoryLocalStore, pending = 0, onOpenPreferences = () => {}) {
  const status = { state: "idle", pending, rejected: 0, skippedOps: 0, lastSyncedAt: null };
  const engine = {
    subscribe: () => () => {},
    getStatus: () => status,
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const close = vi.fn(async () => {});
  const onThemeChange = vi.fn();
  render(
    <SyncContextProvider engine={engine} store={store}>
      <AccountActionsContext.Provider value={close}>
        <AccountMenu
          onOpenPreferences={onOpenPreferences}
          theme="system"
          onThemeChange={onThemeChange}
        />
      </AccountActionsContext.Provider>
    </SyncContextProvider>,
  );
  await act(async () => {});
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Account" }));
  return { close, user, onThemeChange };
}

async function removeLocalData(store: MemoryLocalStore, pending = 0) {
  const { close, user } = await openMenu(store, pending);
  await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove local data" }));
  return { close };
}

describe("AccountMenu", () => {
  it("opens Preferences inside the app", async () => {
    const onOpenPreferences = vi.fn();
    const { user } = await openMenu(new MemoryLocalStore(), 0, onOpenPreferences);
    await user.click(await screen.findByRole("menuitem", { name: "Preferences" }));
    expect(onOpenPreferences).toHaveBeenCalledOnce();
  });

  it("cycles the theme from a Theme row in the account menu", async () => {
    const { user, onThemeChange } = await openMenu(new MemoryLocalStore());
    const row = await screen.findByRole("menuitem", { name: "Theme: System" });
    await user.click(row);
    expect(onThemeChange).toHaveBeenCalledWith("light");
  });

  it("asks before removing a doc draft that is only on this device", async () => {
    const store = new MemoryLocalStore();
    await store.putOfflineDraft(DRAFT);
    const { close } = await removeLocalData(store);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 doc draft is only on this device and will be lost.",
    );
    expect(close).not.toHaveBeenCalled();
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("names both kinds of work when changes are waiting too", async () => {
    const store = new MemoryLocalStore();
    await store.putOfflineDraft(DRAFT);
    await removeLocalData(store, 2);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 changes have not synced and 1 doc draft is only on this device. They will be lost.",
    );
  });

  it("asks when the drafts cannot be read, and not when there is nothing to lose", async () => {
    const broken = new MemoryLocalStore();
    vi.spyOn(broken, "listOfflineDrafts").mockRejectedValue(new Error("replica closed"));
    const first = await removeLocalData(broken);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(first.close).not.toHaveBeenCalled();
    cleanup();

    const second = await removeLocalData(new MemoryLocalStore());
    await waitFor(() => expect(second.close).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
