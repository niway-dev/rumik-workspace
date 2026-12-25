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

  it("publishes the text typed while the first save was on its way", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B edited")));
    let head = { rev: 1, content: doc("A", "B") as unknown };
    const newer = doc("A", "B edited and typed further");
    const saveBody = vi.fn(async (input: { content: unknown }) => {
      if (head.rev === 1) await store.putOfflineDraft({ ...draft(newer), updatedAt: 2 });
      head = { rev: head.rev + 1, content: input.content };
      return { rev: head.rev };
    });
    renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: { loadBody: async () => head, saveBody, isConflict: () => false },
        }),
      { wrapper },
    );
    await waitFor(() => expect(head).toEqual({ rev: 3, content: newer }));
    await waitFor(async () => expect(await store.getOfflineDraft("d1")).toBeNull());
  });

  it("reconciles the newer draft that a resolved merge left behind", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft(draft(doc("A", "B mine")));
    let head = { rev: 2, content: doc("A", "B theirs") as unknown };
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => head,
            saveBody: async (input: { content: unknown }) => {
              head = { rev: head.rev + 1, content: input.content };
              return { rev: head.rev };
            },
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    // Another window of the app stored more text while this one was resolving.
    await store.putOfflineDraft({ ...draft(doc("A", "B mine and more")), updatedAt: 2 });
    act(() => result.current.resolve(0, { source: "theirs", text: "B theirs" }));
    await act(async () => result.current.publish());
    await waitFor(() =>
      expect(result.current.hunks).toContainEqual(
        expect.objectContaining({ kind: "conflict", mine: "B mine and more" }),
      ),
    );
    expect(await store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("keeps a handed-off offline conflict open while the draft is still being read", async () => {
    const { store, wrapper } = harness();
    const stored = draft(doc("A", "B mine"));
    let finishRead = () => {};
    vi.spyOn(store, "getOfflineDraft").mockImplementation(
      () => new Promise((resolve) => (finishRead = () => resolve(stored))),
    );
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: { loadBody: async () => null, saveBody: vi.fn(), isConflict: () => false },
        }),
      { wrapper },
    );
    act(() =>
      result.current.openReview(null, {
        docId: "d1",
        scopeKey: "ws",
        theirsRev: 2,
        base: stored.baseContent,
        mine: stored.draftContent,
        theirs: doc("A", "B theirs"),
        result: { hunks: [], conflictCount: 0 },
      }),
    );
    expect(result.current.reviewing).toBe(true);
    await act(async () => finishRead());
    expect(result.current.hasDraft).toBe(true);
    expect(result.current.reviewing).toBe(true);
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
      publish: true,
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
      publish: true,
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
      publish: true,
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

describe("useOfflineDocMerge with an agent proposal", () => {
  const proposal = (over: Record<string, unknown> = {}) => ({
    changesetId: "cs1",
    opId: "op1",
    name: "docs push: DOC-4",
    source: "cli" as const,
    docId: "d1",
    scopeKey: "ws",
    baseRev: 1,
    content: doc("A", "B proposed"),
    baseContent: doc("A", "B"),
    metaKeys: ["title"],
    savedAt: 1,
    updatedAt: 1,
    ...over,
  });

  it("opens a clean proposal for review without saving, then publishes and discards it", async () => {
    const { wrapper } = harness();
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const onDiscardProposal = vi.fn(async () => {});
    const onPublished = vi.fn();
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposal(),
          onDiscardProposal,
          onPublished,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B", "C by a teammate") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.reviewing).toBe(true));
    expect(result.current.source).toBe("proposal");
    expect(result.current.proposalName).toBe("docs push: DOC-4");
    expect(result.current.proposalMetaKeys).toEqual(["title"]);
    expect(result.current.conflictCount).toBe(0);
    expect(saveBody).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.publish();
    });
    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(onDiscardProposal).toHaveBeenCalledWith("cs1", "op1", expect.any(Number), "published");
    expect(onPublished).toHaveBeenCalledWith(3);
    // The proposal is spent: it does not open again while its changeset is still in the replica.
    expect(result.current.reviewing).toBe(false);
  });

  it("retries the discard of a published proposal still as published", async () => {
    const { wrapper } = harness();
    const onDiscardProposal = vi.fn(async () => {});
    onDiscardProposal.mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposal(),
          onDiscardProposal,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B", "C by a teammate") }),
            saveBody: async () => ({ rev: 3 }),
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.reviewing).toBe(true));
    await act(async () => {
      await result.current.publish();
    });
    expect(result.current.canRetry).toBe(true);
    await act(async () => {
      await result.current.reconcile();
    });
    expect(onDiscardProposal).toHaveBeenLastCalledWith("cs1", "op1", undefined, "published");
    expect(result.current.canRetry).toBe(false);
  });

  it("asks for a decision on an overlap and keeps Keep Theirs from saving anything unasked", async () => {
    const { wrapper } = harness();
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposal(),
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B by a teammate") }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    act(() => result.current.resolve(0, { source: "theirs", text: "B by a teammate" }));
    expect(saveBody).not.toHaveBeenCalled();
  });

  it("rejecting a proposal discards its changeset and leaves the member's offline draft", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft({ ...draft(doc("A", "B own edit")), docId: "other" });
    const onDiscardProposal = vi.fn(async () => {});
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposal(),
          onDiscardProposal,
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B by a teammate") }),
            saveBody: async () => ({ rev: 3 }),
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.reviewing).toBe(true));
    await act(async () => {
      await result.current.discardDraft();
    });
    expect(onDiscardProposal).toHaveBeenCalledWith("cs1", "op1", expect.any(Number));
    expect(result.current.reviewing).toBe(false);
    expect(await store.getOfflineDraft("other")).not.toBeNull();
  });

  it("says why the draft is still there when it changed while it was being reviewed", async () => {
    const { wrapper } = harness();
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposal(),
          onDiscardProposal: async () => ({ discarded: false, stale: true }),
          deps: {
            loadBody: async () => ({ rev: 2, content: doc("A", "B by a teammate") }),
            saveBody: async () => ({ rev: 3 }),
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.reviewing).toBe(true));
    await act(async () => {
      await result.current.discardDraft();
    });
    expect(result.current.reviewing).toBe(false);
    expect(result.current.publishError).toBe(
      "This draft changed while you were reviewing it, so the newer edits were kept.",
    );
    expect(result.current.canRetry).toBe(false);
  });

  it("opens a proposal only once the device is online", async () => {
    const { wrapper } = harness();
    const loadBody = vi.fn(async () => ({ rev: 2, content: doc("A", "B") }));
    const { result, rerender } = renderHook(
      ({ online }: { online: boolean }) =>
        useOfflineDocMerge({
          docId: "d1",
          online,
          codec,
          proposal: proposal(),
          deps: { loadBody, saveBody: async () => ({ rev: 3 }), isConflict: () => false },
        }),
      { wrapper, initialProps: { online: false } },
    );
    expect(result.current.reviewing).toBe(false);
    expect(loadBody).not.toHaveBeenCalled();
    rerender({ online: true });
    await waitFor(() => expect(result.current.source).toBe("proposal"));
  });
});

describe("useOfflineDocMerge: rich hunks, keep both, and stale carry-over", () => {
  it("exposes stable origins, deleted blocks, and conflict block arrays", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Keep", "Drop me", "Mid", "Clash"),
      draftContent: doc("Keep", "Mid", "Clash mine", "Added by me"),
      updatedAt: 1,
    });
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => ({
              rev: 2,
              content: doc("Keep", "Drop me", "Mid", "Clash theirs"),
            }),
            saveBody: vi.fn(async () => ({ rev: 3 })),
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    expect(result.current.hunks).toEqual([
      expect.objectContaining({ kind: "stable", origin: "unchanged", blocks: [para("Keep")] }),
      expect.objectContaining({
        kind: "stable",
        origin: "mine",
        blocks: [],
        deleted: [para("Drop me")],
      }),
      expect.objectContaining({ kind: "stable", origin: "unchanged", blocks: [para("Mid")] }),
      expect.objectContaining({
        kind: "conflict",
        id: 0,
        baseBlocks: [para("Clash")],
        mineBlocks: [para("Clash mine"), para("Added by me")],
        theirsBlocks: [para("Clash theirs")],
      }),
    ]);
  });

  it("resolves source 'both' directly from blocks (theirs then mine) without passing through Markdown", async () => {
    const { store, wrapper } = harness();
    const specialTheirs = { type: "customAtom", attrs: { token: "t-1" } };
    const specialMine = { type: "customAtom", attrs: { token: "m-2" } };
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: { type: "doc", content: [para("Base")] },
      draftContent: { type: "doc", content: [specialMine] },
      updatedAt: 1,
    });
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const strictCodec: MarkdownCodec = {
      toMarkdown: () => "",
      toBlocks: () => {
        throw new Error("must not call toBlocks for source: both");
      },
    };
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec: strictCodec,
          deps: {
            loadBody: async () => ({ rev: 2, content: { type: "doc", content: [specialTheirs] } }),
            saveBody,
            isConflict: () => false,
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(1));
    act(() => result.current.resolve(0, { source: "both", text: "" }));
    await act(() => result.current.publish());
    expect(saveBody).toHaveBeenCalledWith({
      docId: "d1",
      baseRev: 2,
      content: { type: "doc", content: [specialTheirs, specialMine] },
      baseContent: expect.anything(),
      publish: true,
    });
  });

  it("keeps choices for unchanged conflicts matched by content after a stale save, even if indices shift", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Top", "Mid", "First", "Sep", "Second"),
      draftContent: doc("Top mine", "Mid", "First mine", "Sep", "Second mine"),
      updatedAt: 1,
    });
    let head = {
      rev: 2,
      content: doc("Top", "Mid", "First theirs", "Sep", "Second theirs"),
    };
    let firstSave = true;
    const saveBody = vi.fn(async () => {
      if (firstSave) {
        firstSave = false;
        head = {
          rev: 3,
          content: doc("Top theirs", "Mid", "First theirs", "Sep", "Second theirs v2"),
        };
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
    await waitFor(() => expect(result.current.conflictCount).toBe(2));
    act(() => {
      result.current.resolve(0, { source: "mine", text: "First mine" });
      result.current.resolve(1, { source: "theirs", text: "Second theirs" });
    });
    await act(() => result.current.publish());
    await waitFor(() => expect(result.current.conflictCount).toBe(3));
    expect(result.current.resolutions[0]).toBeUndefined();
    expect(result.current.resolutions[1]).toEqual({ source: "mine", text: "First mine" });
    expect(result.current.resolutions[2]).toBeUndefined();
    expect(result.current.publishError).toMatch(/changed/i);
    expect(result.current.publishError).toMatch(/kept/i);
  });

  it("keeps the choices when the reload after a stale save fails and is retried", async () => {
    const { store, wrapper } = harness();
    await store.putOfflineDraft({
      ...draft(doc("A mine", "Mid", "B mine")),
      baseContent: doc("A", "Mid", "B"),
    });
    let head = { rev: 2, content: doc("A theirs", "Mid", "B theirs") };
    let offline = false;
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps: {
            loadBody: async () => {
              if (offline) throw new Error("Network down");
              return head;
            },
            saveBody: async () => {
              head = { rev: 3, content: doc("A theirs", "Mid", "B theirs again") };
              offline = true;
              throw new Error("CONFLICT");
            },
            isConflict: (error) => (error as Error).message === "CONFLICT",
          },
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.conflictCount).toBe(2));
    act(() => {
      result.current.resolve(0, { source: "mine", text: "A mine" });
      result.current.resolve(1, { source: "mine", text: "B mine" });
    });
    await act(() => result.current.publish());
    await waitFor(() => expect(result.current.reconcileError).toBe("Network down"));

    offline = false;
    await act(() => result.current.reconcile());
    await waitFor(() => expect(result.current.conflictCount).toBe(2));
    expect(result.current.resolutions).toEqual({ 0: { source: "mine", text: "A mine" } });
    expect(result.current.publishError).toMatch(/kept/i);
  });

  it("reports a failed reopen after a stale own-draft save and keeps the draft", async () => {
    const { wrapper } = harness();
    const onDiscardProposal = vi.fn(async () => {});
    const ownProposal = {
      changesetId: "cs-file",
      opId: "op-file",
      name: "DOC-1 Plan",
      source: "file" as const,
      docId: "d1",
      scopeKey: "ws",
      baseRev: 1,
      content: doc("A mine"),
      baseContent: doc("A"),
      metaKeys: [],
      savedAt: 1,
      updatedAt: 1,
    };
    const initialConflict = {
      docId: "d1",
      scopeKey: "ws",
      theirsRev: 2,
      base: doc("A"),
      mine: doc("A mine"),
      theirs: doc("A theirs"),
      result: {
        hunks: [
          {
            kind: "conflict" as const,
            id: 0,
            reason: "modify-modify" as const,
            base: [para("A")],
            mine: [para("A mine")],
            theirs: [para("A theirs")],
          },
        ],
        conflictCount: 1,
      },
    };
    const loadBody = vi.fn(async () => {
      throw new Error("Network offline");
    });
    const { result } = renderHook(
      () =>
        useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          onDiscardProposal,
          deps: {
            loadBody,
            saveBody: async () => {
              throw new Error("CONFLICT");
            },
            isConflict: (error) => (error as Error).message === "CONFLICT",
          },
        }),
      { wrapper },
    );

    act(() => result.current.openReview(ownProposal, initialConflict));
    act(() => result.current.resolve(0, { source: "mine", text: "A mine" }));
    await act(() => result.current.publish());

    await waitFor(() =>
      expect(result.current.publishError).toMatch(/draft is still saved.*open it again/i),
    );
    expect(result.current.reviewing).toBe(false);
    expect(onDiscardProposal).not.toHaveBeenCalled();
  });
});
