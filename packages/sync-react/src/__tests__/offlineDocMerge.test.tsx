import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine } from "@rumik/application/sync";
import type { ConflictResolver, MarkdownCodec } from "@rumik/domain/docs";
import { SyncContextProvider, useOfflineDocMerge, useSettledOnline } from "../index";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });
const textOf = (blocks: Record<string, unknown>[]) =>
  blocks
    .map((b) => ((b.content as { text: string }[] | undefined) ?? []).map((t) => t.text).join(""))
    .join("\n\n");
const codec: MarkdownCodec = {
  toMarkdown: textOf,
  toBlocks: (markdown) => {
    if (markdown === "!!bad") throw new Error("not supported");
    // Like the real codec: an empty Markdown string is one empty paragraph, not no block.
    return markdown === "" ? [{ type: "paragraph" }] : markdown.split("\n\n").map(para);
  },
};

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
    listOrphanedDrafts: async () => [],
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { store, wrapper };
}

const draft = (mine: unknown) => ({
  docId: "d1",
  scopeKey: "ws",
  baseBodyRev: 1,
  baseContent: doc("A", "B"),
  draftContent: mine,
  updatedAt: 1,
});

describe("useOfflineDocMerge", () => {
  it("fast-forwards a draft whose base is still the head and drops it", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B edited")));
    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const onPublished = vi.fn();
    renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          onPublished,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("A", "B") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(2));
    expect(saveBody).toHaveBeenCalledWith({
      docId: "d1",
      baseRev: 1,
      content: doc("A", "B edited"),
      baseContent: expect.anything(),
    });
    expect(await store.getOfflineDraft("d1")).toBeNull();
  });

  it("does not reconcile while offline", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B edited")));
    const loadBody = vi.fn(async () => null);
    renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: false,
          codec,
          deps: { loadBody, saveBody: vi.fn(), isConflict: () => false },
        }),
      { wrapper },
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(loadBody).not.toHaveBeenCalled();
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("holds a conflict, publishes only the explicit resolution and surfaces invalid text", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    expect(saveBody).not.toHaveBeenCalled();
    const conflict = result.current.hunks.find((h) => h.kind === "conflict");
    expect(conflict).toMatchObject({ mine: "B mine", theirs: "B theirs", base: "B" });

    act(() => result.current.resolve(0, { source: "edited", text: "!!bad" }));
    await act(() => result.current.publish());
    expect(result.current.errors[0]).toBe("not supported");
    expect(saveBody).not.toHaveBeenCalled();

    act(() => result.current.resolve(0, { source: "theirs", text: "B theirs" }));
    await act(() => result.current.publish());
    expect(saveBody).toHaveBeenCalledWith({
      docId: "d1",
      baseRev: 2,
      content: doc("A", "B theirs"),
      baseContent: expect.anything(),
    });
    await waitFor(() => expect(result.current.conflictCount).toBe(0));
    expect(await store.getOfflineDraft("d1")).toBeNull();
  });

  it("stages a resolver proposal without publishing it", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const resolver: ConflictResolver = {
      id: "claude",
      label: "Resolve with Claude",
      resolve: async () => "INTENT: mine keeps B\nINTENT: theirs edits B\n=== MERGED ===\nB both",
    };
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          resolver,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    act(() => result.current.runResolver(0));
    await waitFor(() => expect(result.current.proposals[0]?.status).toBe("ready"));
    expect(result.current.proposals[0]).toMatchObject({ text: "B both" });
    expect(result.current.resolutions[0]).toBeUndefined();
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("merges again when a teammate saved during the resolution", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    let head = { rev: 2, content: doc("A", "B theirs") };
    let first = true;
    const saveBody = vi.fn(async () => {
      if (first) {
        first = false;
        head = { rev: 3, content: doc("A", "B theirs again") };
        throw new Error("CONFLICT");
      }
      return { rev: 4 };
    });
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => head,
            saveBody,
            isConflict: (error) => (error as Error).message === "CONFLICT",
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    act(() => result.current.resolve(0, { source: "mine", text: "B mine" }));
    await act(() => result.current.publish());
    await waitFor(() => expect(result.current.hunks.length).toBeGreaterThan(0));
    expect(result.current.resolutions).toEqual({});
    expect(result.current.hunks.find((h) => h.kind === "conflict")).toMatchObject({
      theirs: "B theirs again",
    });
    expect(result.current.publishError).toMatch(/teammate saved/);
  });
  it("keeping a deletion deletes the block, and blank text is no block", async () => {
    const { store, wrapper } = harness();
    // Mine deleted `B`; theirs edited it.
    await store.putOfflineDraft(draft(doc("A")));
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    expect(result.current.hunks.find((h) => h.kind === "conflict")).toMatchObject({ mine: "" });
    act(() => result.current.resolve(0, { source: "mine", text: "" }));
    await act(() => result.current.publish());
    expect(saveBody).toHaveBeenCalledWith({
      docId: "d1",
      baseRev: 2,
      content: doc("A"),
      baseContent: expect.anything(),
    });
  });

  it("an edited resolution that is blank deletes the block too", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    act(() => result.current.resolve(0, { source: "edited", text: "  \n" }));
    await act(() => result.current.publish());
    expect(saveBody).toHaveBeenCalledWith({
      docId: "d1",
      baseRev: 2,
      content: doc("A"),
      baseContent: expect.anything(),
    });
  });

  it("drops the conflict of the previous doc when another doc opens", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    const { result, rerender } = renderHook(
      ({ docId }: { docId: string }) =>
        useOfflineDocMerge({
          docId,
          online: true,
          codec,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
            saveBody: vi.fn(),
            isConflict: () => false,
          },
        }),
      { wrapper, initialProps: { docId: "d1" } },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    rerender({ docId: "d2" });
    expect(result.current.conflictCount).toBe(0);
    expect(result.current.hunks).toEqual([]);
    rerender({ docId: "d1" });
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
  });

  it("reports a reconcile that failed and retries on demand", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B edited")));
    let fail = true;
    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => {
              if (fail) throw new Error("Network down");
              return { rev: 1, content: doc("A", "B") };
            },
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.reconcileError).toBe("Network down"));
    fail = false;
    await act(() => result.current.reconcile());
    await waitFor(() => expect(saveBody).toHaveBeenCalled());
    expect(result.current.reconcileError).toBeUndefined();
  });
});

describe("useSettledOnline", () => {
  it("waits for the editor to flush before it reports the connection", async () => {
    let release: () => void = () => {};
    const flush = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const editor = { current: { flush } };
    const { result, rerender } = renderHook(
      ({ online }: { online: boolean }) => useSettledOnline(online, editor),
      { initialProps: { online: false } },
    );
    expect(result.current).toBe(false);
    rerender({ online: true });
    expect(flush).toHaveBeenCalledTimes(1);
    expect(result.current).toBe(false);
    await act(async () => release());
    await waitFor(() => expect(result.current).toBe(true));
  });
});
