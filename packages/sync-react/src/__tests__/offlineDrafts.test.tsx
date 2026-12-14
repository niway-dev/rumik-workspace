import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import {
  SyncContextProvider,
  useOfflineDraft,
  useOfflineDraftActions,
  useOfflineDrafts,
  useOrphanedDrafts,
} from "../index";

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

function harness() {
  const store = new MemoryLocalStore();
  const engine = {
    subscribe: () => () => {},
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    stop: () => {},
    idle: async () => {},
    listOrphanedDrafts: async () => {
      const held = new Set((await store.getAccessState())?.scopes ?? []);
      return (await store.listOfflineDrafts()).filter((d) => !held.has(d.scopeKey));
    },
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { store, wrapper };
}

describe("offline draft hooks", () => {
  it("shows a saved draft, keeps its base on a second save and drops it on discard", async () => {
    const { wrapper } = harness();
    const { result } = renderHook(
      () => ({
        draft: useOfflineDraft("d1"),
        all: useOfflineDrafts(),
        actions: useOfflineDraftActions(() => 50),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.draft).toBeNull());

    await act(() =>
      result.current.actions.save({
        docId: "d1",
        scopeKey: "ws",
        baseBodyRev: 2,
        baseContent: doc("base"),
        draftContent: doc("first"),
      }),
    );
    await waitFor(() => expect(result.current.draft?.draftContent).toEqual(doc("first")));
    expect(result.current.draft?.updatedAt).toBe(50);

    await act(() =>
      result.current.actions.save({
        docId: "d1",
        scopeKey: "ws",
        baseBodyRev: 9,
        baseContent: doc("other"),
        draftContent: doc("second"),
      }),
    );
    await waitFor(() => expect(result.current.draft?.draftContent).toEqual(doc("second")));
    expect(result.current.draft?.baseBodyRev).toBe(2);
    expect(result.current.all).toHaveLength(1);

    await act(() => result.current.actions.discard("d1"));
    await waitFor(() => expect(result.current.draft).toBeNull());
    expect(result.current.all).toEqual([]);
  });

  it("lists the drafts of a scope the member no longer holds", async () => {
    const { store, wrapper } = harness();
    await store.setAccessState({ accessVersion: 1, scopes: ["ws"] });
    const { result } = renderHook(
      () => ({ orphans: useOrphanedDrafts(), actions: useOfflineDraftActions() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.orphans).toEqual([]));
    await act(async () => {
      await result.current.actions.save({
        docId: "d2",
        scopeKey: "team:B",
        baseBodyRev: 1,
        baseContent: doc("a"),
        draftContent: doc("b"),
      });
      await result.current.actions.save({
        docId: "d3",
        scopeKey: "ws",
        baseBodyRev: 1,
        baseContent: doc("a"),
        draftContent: doc("b"),
      });
    });
    await waitFor(() => expect(result.current.orphans?.map((d) => d.docId)).toEqual(["d2"]));
  });
});
