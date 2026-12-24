import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider } from "@rumik/sync-react";
import { AccountActionsContext } from "../account-actions";
import { AccountMenu } from "../account-menu";

async function removeLocalData() {
  const store = new MemoryLocalStore();
  await store.putOfflineDraft({
    docId: "d1",
    scopeKey: "ws",
    baseBodyRev: 1,
    baseContent: {},
    draftContent: {},
    updatedAt: 1,
  });
  const status = { state: "idle", pending: 0, rejected: 0, skippedOps: 0, lastSyncedAt: null };
  const engine = {
    subscribe: () => () => {},
    getStatus: () => status,
    stop: () => {},
    idle: async () => {},
  } as unknown as SyncEngine;
  const close = vi.fn(async () => {});
  render(
    <SyncContextProvider engine={engine} store={store}>
      <AccountActionsContext.Provider value={close}>
        <AccountMenu />
      </AccountActionsContext.Provider>
    </SyncContextProvider>,
  );
  await act(async () => {});
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "Account" }));
  await user.click(await screen.findByRole("menuitem", { name: "Sign out and remove local data" }));
  return { close, store };
}

describe("AccountMenu", () => {
  it("asks before removing a doc draft that is only on this device", async () => {
    const { close, store } = await removeLocalData();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 doc draft is only on this device and will be lost.",
    );
    expect(close).not.toHaveBeenCalled();
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
  });
});
