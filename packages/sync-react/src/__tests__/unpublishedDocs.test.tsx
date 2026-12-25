import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createSyncEngine, type SyncEngine } from "@rumik/application/sync";
import type { ISyncTransport, LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  appendToOpenChangeset,
  finishChangesetDoc,
  serializeOnStore,
  SyncContextProvider,
  useDocDraftActions,
  useDocProposals,
  useOfflineDocMerge,
  useSyncEngine,
  useUnpublishedDocs,
  type DocProposalView,
} from "../index";

const USER_SCOPE = "user:m1";
const TEAM_A = "team:t1";
const TEAM_B = "team:t2";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
): LocalRow => ({
  table,
  id,
  scopeKey,
  rev: 1,
  data: { id, scopeKey, ...data },
});

function createHarness(store: MemoryLocalStore) {
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    stop: () => {},
    idle: async () => {},
    syncOnce: vi.fn(async () => {}),
    listOrphanedDrafts: async () => [],
  } as unknown as SyncEngine;
  const emit = () => {
    for (const fn of listeners) fn();
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { engine, wrapper, emit };
}

async function seedBase(store: MemoryLocalStore, scopes = ["ws", USER_SCOPE, TEAM_A]) {
  await store.setAccessState({ accessVersion: 1, scopes });
  for (const scopeKey of scopes) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey, seq: 1 } });
  }
}

const csRow = (
  id: string,
  source: "file" | "app" | "cli" | "mcp",
  over: Record<string, unknown> = {},
) =>
  row("changesets", id, USER_SCOPE, {
    status: "open",
    source,
    name: `Draft ${id}`,
    updatedAt: 100,
    ...over,
  });

const docOpRow = (
  id: string,
  changesetId: string,
  docId: string,
  scopeKey: string,
  content: unknown,
  over: Record<string, unknown> = {},
) =>
  row("changesetOps", id, USER_SCOPE, {
    changesetId,
    seq: 1,
    opType: "update",
    targetKind: "doc",
    targetId: docId,
    targetScopeKey: scopeKey,
    baseRev: 1,
    createdAt: 100,
    patch: {
      contentJson: JSON.stringify(content),
      ...(over.baseContent === undefined
        ? {}
        : { baseContentJson: JSON.stringify(over.baseContent) }),
    },
    ...over,
  });

describe("useUnpublishedDocs", () => {
  it("lists changesets and offline drafts newest first, with titles from docs and docGrants, excluding private docs and issue drafts", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d-ws", "ws", {
          number: 1,
          title: "Launch plan",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d-priv", USER_SCOPE, {
          number: 2,
          title: "Private note",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d-arch", "ws", {
          number: 3,
          title: "Old spec",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
          archivedAt: 50,
        }),
        row("docGrants", "g-edit", TEAM_A, {
          docId: "d-grant",
          sourceTeamId: "t2",
          granteeTeamId: "t1",
          role: "edit",
          docNumber: 4,
          docTitle: "Shared runbook",
          docStatus: "published",
        }),
        row("docGrants", "g-view", TEAM_A, {
          docId: "d-view",
          sourceTeamId: "t2",
          granteeTeamId: "t1",
          role: "view",
          docNumber: 5,
          docTitle: "Read-only guide",
          docStatus: "published",
        }),
        csRow("cs-file", "file", { name: "DOC-1 Launch plan", updatedAt: 200 }),
        docOpRow("op-file", "cs-file", "d-ws", "ws", doc("file edit"), { createdAt: 200 }),
        csRow("cs-grant", "file", { name: "DOC-4 Shared runbook", updatedAt: 400 }),
        docOpRow("op-grant", "cs-grant", "d-grant", TEAM_B, doc("grant edit"), { createdAt: 400 }),
        csRow("cs-agent", "cli", { name: "docs push", updatedAt: 300 }),
        docOpRow("op-agent", "cs-agent", "d-ws", "ws", doc("agent edit"), { createdAt: 300 }),
        csRow("cs-arch", "file", { name: "DOC-3 Old spec", updatedAt: 150 }),
        docOpRow("op-arch", "cs-arch", "d-arch", "ws", doc("archived edit"), { createdAt: 150 }),
        csRow("cs-view", "file", { name: "DOC-5 Read-only guide", updatedAt: 120 }),
        docOpRow("op-view", "cs-view", "d-view", TEAM_B, doc("view edit"), { createdAt: 120 }),
        csRow("cs-issue", "app", { name: "Issue draft", updatedAt: 999 }),
        row("changesetOps", "op-issue", USER_SCOPE, {
          changesetId: "cs-issue",
          seq: 1,
          opType: "update",
          targetKind: "issue",
          targetId: "i1",
          targetScopeKey: TEAM_A,
          baseRev: 1,
          patch: { title: "Renamed issue" },
        }),
        csRow("cs-syncing", "file", {
          name: "DOC-1 Launch plan",
          updatedAt: 500,
          pendingOperationId: "out-1",
        }),
        docOpRow("op-syncing", "cs-syncing", "d-ws", "ws", doc("queued"), {
          createdAt: 500,
          pendingOperationId: "out-2",
        }),
      ],
      deletes: [],
    });
    await store.enqueue({
      operationId: "out-1",
      fn: "changesets:createChangeset",
      args: {
        workspaceId: "w1",
        changesetId: "cs-syncing",
        name: "DOC-1 Launch plan",
        source: "file",
      },
      scopeKey: USER_SCOPE,
      createdAt: 500,
      attempts: 0,
    });
    await store.putOfflineDraft({
      docId: "d-ws",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("a"),
      draftContent: doc("offline"),
      updatedAt: 350,
    });
    await store.putOfflineDraft({
      docId: "d-priv",
      scopeKey: USER_SCOPE,
      baseBodyRev: 1,
      baseContent: doc("p"),
      draftContent: doc("p edited"),
      updatedAt: 900,
    });

    const { wrapper } = createHarness(store);
    const { result } = renderHook(() => useUnpublishedDocs(), { wrapper });
    await waitFor(() => expect(result.current.length).toBeGreaterThan(0));

    expect(result.current).toEqual([
      {
        docId: "d-ws",
        title: "Launch plan",
        origin: "file",
        changesetId: "cs-syncing",
        savedAt: 500,
        state: "syncing",
      },
      {
        docId: "d-grant",
        title: "Shared runbook",
        origin: "file",
        changesetId: "cs-grant",
        savedAt: 400,
        state: "ready",
      },
      {
        docId: "d-ws",
        title: "Launch plan",
        origin: "offline",
        changesetId: null,
        savedAt: 350,
        state: "ready",
      },
      {
        docId: "d-ws",
        title: "Launch plan",
        origin: "agent",
        changesetId: "cs-agent",
        savedAt: 300,
        state: "ready",
      },
      {
        docId: "d-arch",
        title: "Old spec",
        origin: "file",
        changesetId: "cs-arch",
        savedAt: 150,
        state: "noAccess",
      },
      {
        docId: "d-view",
        title: "Read-only guide",
        origin: "file",
        changesetId: "cs-view",
        savedAt: 120,
        state: "noAccess",
      },
    ]);
  });
});

describe("useDocDraftActions", () => {
  const codec = {
    toMarkdown: (blocks: Record<string, unknown>[]) =>
      blocks
        .map((b) =>
          ((b.content as { text: string }[] | undefined) ?? []).map((t) => t.text).join(""),
        )
        .join("\n\n"),
    toBlocks: (text: string) =>
      text === "" ? [{ type: "paragraph" }] : text.split("\n\n").map(para),
  };

  it("own drafts wait for a click; only agent proposals open the review by themselves", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        csRow("cs-file", "file", { name: "DOC-1 Launch plan" }),
        docOpRow("op-file", "cs-file", "d1", "ws", doc("mine"), { baseContent: doc("base") }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const loadBody = vi.fn(async () => ({ rev: 1, content: doc("base") }));
    const { result } = renderHook(
      () => {
        const proposals = useDocProposals("d1");
        const merge = useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          proposal: proposals[0] ?? null,
          deps: { loadBody, saveBody: vi.fn(), isConflict: () => false },
        });
        return { proposals, merge };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(result.current.merge.reviewing).toBe(false);
    expect(loadBody).not.toHaveBeenCalled();
  });

  it("publishes a clean merge and discards; opens review on overlap without saving; asks first on discard", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Launch",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        csRow("cs1", "file", { name: "DOC-1 Launch" }),
        docOpRow("op1", "cs1", "d1", "ws", doc("A", "B mine", "C"), {
          baseContent: doc("A", "B", "C"),
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    let head = { rev: 2, content: doc("A", "B", "C theirs") };
    const saveBody = vi.fn(async ({ content }: { content: unknown }) => {
      head = { rev: head.rev + 1, content: content as ReturnType<typeof doc> };
      return { rev: head.rev };
    });
    const discardChangeset = vi.fn(async () => {});
    const onOpenReview = vi.fn();
    const onPublished = vi.fn();

    const { result } = renderHook(
      () => {
        const proposals = useDocProposals("d1");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => head,
            saveBody,
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview,
          onPublished,
        });
        return { proposals, actions };
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    const draft = result.current.proposals[0]!;

    act(() => result.current.actions.discard(draft));
    expect(result.current.actions.pendingDiscard?.changesetId).toBe("cs1");
    expect(discardChangeset).not.toHaveBeenCalled();
    act(() => result.current.actions.cancelDiscard());
    expect(result.current.actions.pendingDiscard).toBeNull();

    await act(async () => {
      const outcome = await result.current.actions.publish(draft);
      expect(outcome).toEqual({ status: "published", rev: 3 });
    });
    expect(saveBody).toHaveBeenCalledWith(
      expect.objectContaining({ docId: "d1", baseRev: 2, content: doc("A", "B mine", "C theirs") }),
    );
    expect(discardChangeset).toHaveBeenCalledWith("cs1", expect.any(Number), "published");
    expect(onOpenReview).not.toHaveBeenCalled();
    expect(onPublished).toHaveBeenCalledWith(3);

    saveBody.mockClear();
    discardChangeset.mockClear();
    head = { rev: 4, content: doc("A", "B theirs", "C") };
    const overlapDraft: DocProposalView = { ...draft, changesetId: "cs1-overlap" };
    await act(async () => {
      const outcome = await result.current.actions.publish(overlapDraft);
      expect(outcome.status).toBe("conflict");
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(onOpenReview).toHaveBeenCalledWith(
      overlapDraft,
      expect.objectContaining({ docId: "d1" }),
    );
  });

  it("handles teammate saving in between, failed discard retry, live/oversized session refusal, body-less doc, and old mixed changeset", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "One",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d2", "ws", {
          number: 2,
          title: "Two",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d-empty", "ws", {
          number: 3,
          title: "Empty",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        csRow("cs-mix", "file", { name: "File edits 2026-12-01" }),
        docOpRow("op-m1", "cs-mix", "d1", "ws", doc("A", "B1"), {
          seq: 1,
          baseContent: doc("A", "B"),
        }),
        docOpRow("op-m2", "cs-mix", "d2", "ws", doc("W", "X", "Y1"), {
          seq: 2,
          baseContent: doc("W", "X", "Y"),
        }),
        csRow("cs-empty", "file", { name: "DOC-3 Empty" }),
        row("changesetOps", "op-empty", USER_SCOPE, {
          changesetId: "cs-empty",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d-empty",
          targetScopeKey: "ws",
          unknownBase: true,
          createdAt: 100,
          patch: { contentJson: JSON.stringify(doc("first content")) },
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);

    const bodies = new Map<string, { rev: number; content: unknown } | null>([
      ["d1", { rev: 1, content: doc("A", "B") }],
      ["d2", { rev: 1, content: doc("W", "X", "Y") }],
      ["d-empty", null],
    ]);
    let liveBodyD2: { content: unknown } | null = null;
    let failFirstSaveConflict = true;
    let failDiscardOnce = false;
    let refuseOversized = false;
    const saveBody = vi.fn(
      async ({ docId, baseRev, content }: { docId: string; baseRev: number; content: unknown }) => {
        if (refuseOversized) throw new Error("The merged document is too large");
        if (docId === "d1" && failFirstSaveConflict) {
          failFirstSaveConflict = false;
          bodies.set("d1", { rev: 2, content: doc("A", "B", "C teammate") });
          throw Object.assign(new Error("CONFLICT"), { conflict: true });
        }
        const next = { rev: baseRev + 1, content };
        bodies.set(docId, next);
        if (docId === "d2" && liveBodyD2 !== null) liveBodyD2 = { content };
        return { rev: next.rev };
      },
    );
    const discardChangeset = vi.fn(async () => {
      if (failDiscardOnce) {
        failDiscardOnce = false;
        throw new Error("network down");
      }
    });
    const onOpenReview = vi.fn();

    const { result } = renderHook(
      () => {
        const list = useUnpublishedDocs();
        const d1 = useDocProposals("d1");
        const d2 = useDocProposals("d2");
        const dEmpty = useDocProposals("d-empty");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async (id) => bodies.get(id) ?? null,
            loadLiveBody: async (id) => (id === "d2" ? liveBodyD2 : null),
            saveBody,
            isConflict: (err) => Boolean((err as { conflict?: boolean })?.conflict),
          },
          discardChangeset,
          onOpenReview,
        });
        return { list, d1, d2, dEmpty, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.list).toHaveLength(3));

    await act(async () => {
      const outcome = await result.current.actions.publish(result.current.dEmpty[0]!);
      expect(outcome).toEqual({ status: "published", rev: 1 });
    });
    expect(discardChangeset).toHaveBeenCalledWith("cs-empty", expect.any(Number), "published");

    discardChangeset.mockClear();
    await act(async () => {
      const outcome = await result.current.actions.publish(result.current.d1[0]!);
      expect(outcome).toEqual({ status: "published", rev: 3 });
    });
    expect(bodies.get("d1")?.content).toEqual(doc("A", "B1", "C teammate"));
    expect(discardChangeset).not.toHaveBeenCalled();

    liveBodyD2 = { content: doc("W live", "X", "Y") };
    refuseOversized = true;
    await act(async () => {
      await expect(result.current.actions.publish(result.current.d2[0]!)).rejects.toThrow(
        "The merged document is too large",
      );
    });
    expect(discardChangeset).not.toHaveBeenCalled();
    refuseOversized = false;

    failDiscardOnce = true;
    await act(async () => {
      await expect(result.current.actions.publish(result.current.d2[0]!)).rejects.toThrow(
        /could not be discarded/,
      );
    });
    expect(bodies.get("d2")).toEqual({ rev: 2, content: doc("W live", "X", "Y1") });
    expect(discardChangeset).toHaveBeenCalledTimes(1);

    saveBody.mockClear();
    await act(async () => {
      const outcome = await result.current.actions.publish(result.current.d2[0]!);
      expect(outcome).toEqual({ status: "published", rev: 2 });
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).toHaveBeenCalledTimes(2);
    expect(discardChangeset).toHaveBeenLastCalledWith("cs-mix", expect.any(Number), "published");
  });

  it("never guesses an unknown base (pruned revision or unknownBase after server moved on)", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    const { wrapper } = createHarness(store);
    const onOpenReview = vi.fn();
    const saveBody = vi.fn();

    const { result } = renderHook(
      () =>
        useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => ({ rev: 60, content: doc("server text") }),
            loadBodyAt: async () => null,
            saveBody,
            isConflict: () => false,
          },
          discardChangeset: vi.fn(async () => {}),
          onOpenReview,
        }),
      { wrapper },
    );

    const prunedDraft: DocProposalView = {
      changesetId: "cs-old",
      opId: "op-old",
      name: "DOC-1",
      source: "file",
      docId: "d1",
      scopeKey: "ws",
      baseRev: 1,
      content: doc("my text"),
      baseContent: null,
      metaKeys: [],
      savedAt: 1,
      updatedAt: 1,
    };
    await act(async () => {
      const outcome = await result.current.publish(prunedDraft);
      expect(outcome.status).toBe("conflict");
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(onOpenReview).toHaveBeenCalledWith(
      prunedDraft,
      expect.objectContaining({ result: expect.objectContaining({ conflictCount: 1 }) }),
    );

    onOpenReview.mockClear();
    const unknownBaseDraft: DocProposalView = {
      changesetId: "cs-unknown",
      opId: "op-unknown",
      name: "DOC-1",
      source: "file",
      docId: "d1",
      scopeKey: "ws",
      baseRev: null,
      content: doc("my first draft"),
      baseContent: null,
      metaKeys: [],
      savedAt: 2,
      updatedAt: 2,
    };
    await act(async () => {
      const outcome = await result.current.publish(unknownBaseDraft);
      expect(outcome.status).toBe("conflict");
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(onOpenReview).toHaveBeenCalledWith(
      unknownBaseDraft,
      expect.objectContaining({
        base: null,
        result: expect.objectContaining({ conflictCount: 1 }),
      }),
    );
  });

  it("lets one stale file open review without stopping another file from being published, and handles edit-grant + live OT session", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d-stale", "ws", {
          number: 1,
          title: "Stale doc",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docGrants", "g-edit", TEAM_A, {
          docId: "d-grant",
          sourceTeamId: "t2",
          granteeTeamId: "t1",
          role: "edit",
          docNumber: 2,
          docTitle: "Shared edit doc",
          docStatus: "published",
        }),
        csRow("cs-stale", "file", { name: "DOC-1 Stale doc", updatedAt: 100 }),
        docOpRow("op-stale", "cs-stale", "d-stale", "ws", doc("A", "B mine"), {
          baseContent: doc("A", "B"),
        }),
        csRow("cs-grant", "file", { name: "DOC-2 Shared edit doc", updatedAt: 200 }),
        docOpRow("op-grant", "cs-grant", "d-grant", TEAM_B, doc("Hello", "Grant edit"), {
          baseContent: doc("Hello", "Original"),
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const mergedIntoOt: unknown[] = [];
    const saveBody = vi.fn(async ({ docId, content }: { docId: string; content: unknown }) => {
      if (docId === "d-grant") {
        mergedIntoOt.push(content);
        return { rev: 2 };
      }
      return { rev: 2 };
    });
    const discardChangeset = vi.fn(async () => {});
    const onOpenReview = vi.fn();

    const { result } = renderHook(
      () => {
        const list = useUnpublishedDocs();
        const stale = useDocProposals("d-stale");
        const grant = useDocProposals("d-grant");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async (id) =>
              id === "d-stale"
                ? { rev: 2, content: doc("A", "B theirs") }
                : { rev: 2, content: doc("Hello", "Original") },
            loadLiveBody: async (id) =>
              id === "d-grant" ? { content: doc("Hello", "Original", "Live editor line") } : null,
            saveBody,
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview,
        });
        return { list, stale, grant, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.list).toHaveLength(2));
    expect(result.current.list.find((e) => e.docId === "d-grant")).toMatchObject({
      title: "Shared edit doc",
      state: "ready",
    });

    await act(async () => {
      const outcome = await result.current.actions.publish(result.current.stale[0]!);
      expect(outcome.status).toBe("conflict");
    });
    expect(discardChangeset).not.toHaveBeenCalled();

    await act(async () => {
      const outcome = await result.current.actions.publish(result.current.grant[0]!);
      expect(outcome).toEqual({ status: "published", rev: 2 });
    });
    expect(mergedIntoOt).toEqual([doc("Hello", "Grant edit", "Live editor line")]);
    expect(discardChangeset).toHaveBeenCalledWith("cs-grant", expect.any(Number), "published");
  });

  it("opens review against the live OT body when saveBody hits MERGE_CONFLICT on a live session", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    const { wrapper } = createHarness(store);
    const onOpenReview = vi.fn();
    const discardChangeset = vi.fn(async () => {});
    const overlapErr = Object.assign(new Error("The changes overlap"), { overlap: true });
    let liveReads = 0;

    const { result } = renderHook(
      () =>
        useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("A", "B") }),
            saveBody: async () => {
              throw overlapErr;
            },
            isConflict: () => false,
            isOverlap: (err) => err === overlapErr,
            loadLiveBody: async () => {
              liveReads += 1;
              return liveReads === 1 ? null : { content: doc("A", "B live editor") };
            },
          },
          discardChangeset,
          onOpenReview,
        }),
      { wrapper },
    );

    const draft: DocProposalView = {
      changesetId: "cs-ot",
      opId: "op-ot",
      name: "DOC-1",
      source: "file",
      docId: "d1",
      scopeKey: "ws",
      baseRev: 1,
      content: doc("A", "B mine"),
      baseContent: doc("A", "B"),
      metaKeys: [],
      savedAt: 1,
      updatedAt: 1,
    };
    await act(async () => {
      const outcome = await result.current.publish(draft);
      expect(outcome.status).toBe("conflict");
    });
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(onOpenReview).toHaveBeenCalledWith(
      draft,
      expect.objectContaining({ theirs: doc("A", "B live editor") }),
    );
  });

  it("refreshes useDocProposals when one doc of a legacy mixed changeset is handled", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        csRow("cs-mix", "file", { name: "File edits 2026-12-01" }),
        docOpRow("op-d1", "cs-mix", "d1", "ws", doc("A", "B1"), {
          seq: 1,
          baseContent: doc("A", "B"),
        }),
        docOpRow("op-d2", "cs-mix", "d2", "ws", doc("X", "Y1"), {
          seq: 2,
          baseContent: doc("X", "Y"),
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const discardChangeset = vi.fn(async () => {});

    const { result } = renderHook(
      () => {
        const d1 = useDocProposals("d1");
        const d2 = useDocProposals("d2");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async (id) =>
              id === "d1" ? { rev: 1, content: doc("A", "B") } : { rev: 1, content: doc("X", "Y") },
            saveBody: async () => ({ rev: 2 }),
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview: vi.fn(),
        });
        return { d1, d2, actions };
      },
      { wrapper },
    );

    await waitFor(() => {
      expect(result.current.d1).toHaveLength(1);
      expect(result.current.d2).toHaveLength(1);
    });

    await act(async () => {
      await result.current.actions.publish(result.current.d1[0]!);
    });

    expect(discardChangeset).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.d1).toEqual([]), { timeout: 300 });
    expect(result.current.d2).toHaveLength(1);
  });

  it("does not discard a changeset when a newer op arrives during merge review", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        csRow("cs1", "file", { name: "DOC-1 Launch" }),
        docOpRow("op-1", "cs1", "d1", "ws", doc("A", "B v1"), {
          seq: 1,
          createdAt: 100,
          baseContent: doc("A", "B"),
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const saveBody = vi.fn(async () => ({ rev: 3 }));
    const discardChangeset = vi.fn(async () => {});
    const deps = {
      loadBody: async () => ({ rev: 2, content: doc("A", "B theirs") }),
      saveBody,
      isConflict: () => false,
    };

    const { result } = renderHook(
      () => {
        const sync = useSyncEngine();
        const proposals = useDocProposals("d1");
        const merge = useOfflineDocMerge({
          docId: "d1",
          online: true,
          codec,
          deps,
          onDiscardProposal: async (changesetId: string, opId?: string) => {
            await serializeOnStore(sync.store, () =>
              finishChangesetDoc({
                store: sync.store,
                reader: sync.reader,
                engine: sync.engine,
                changesetId,
                docId: "d1",
                ...(opId === undefined ? {} : { opId }),
                discardChangeset,
              }),
            );
          },
        });
        const actions = useDocDraftActions({
          online: true,
          deps,
          discardChangeset,
          onOpenReview: (draft, conflict) => merge.openReview(draft, conflict),
        });
        return { sync, proposals, merge, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    await act(async () => {
      await result.current.actions.review(result.current.proposals[0]!);
    });
    expect(result.current.merge.reviewing).toBe(true);

    await act(async () => {
      await store.applyBatch({
        upserts: [
          docOpRow("op-2", "cs1", "d1", "ws", doc("A", "B v2"), {
            seq: 2,
            createdAt: 200,
            baseContent: doc("A", "B"),
          }),
        ],
        deletes: [],
      });
      result.current.sync.reader.touch(["changesetOps"]);
    });

    act(() => result.current.merge.resolve(0, { source: "mine", text: "B v1" }));
    await act(async () => {
      await result.current.merge.publish();
    });

    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(discardChangeset).not.toHaveBeenCalled();
    await waitFor(() => expect(result.current.proposals[0]?.content).toEqual(doc("A", "B v2")));
  });

  it("refuses to discard and asks again when a newer op arrives while discard confirmation is open", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        csRow("cs1", "file", { name: "DOC-1 Launch" }),
        docOpRow("op-1", "cs1", "d1", "ws", doc("v1"), { seq: 1, createdAt: 100 }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const discardChangeset = vi.fn(async () => {});

    const { result } = renderHook(
      () => {
        const proposals = useDocProposals("d1");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("base") }),
            saveBody: vi.fn(),
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview: vi.fn(),
        });
        return { proposals, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    act(() => result.current.actions.discard(result.current.proposals[0]!));
    expect(result.current.actions.pendingDiscard?.changesetId).toBe("cs1");

    await store.applyBatch({
      upserts: [docOpRow("op-2", "cs1", "d1", "ws", doc("v2"), { seq: 2, createdAt: 200 })],
      deletes: [],
    });

    await act(async () => {
      await result.current.actions.confirmDiscard().catch(() => {});
    });

    expect(discardChangeset).not.toHaveBeenCalled();
    expect(result.current.actions.pendingDiscard?.content).toEqual(doc("v2"));
    expect(result.current.actions.errorFor("cs1:d1")).toMatch(/changed/i);
    expect(result.current.actions.errorFor("cs-other:d2")).toBeUndefined();

    await act(async () => {
      await result.current.actions.confirmDiscard();
    });
    expect(discardChangeset).toHaveBeenCalledWith("cs1", expect.any(Number));
    expect(result.current.actions.pendingDiscard).toBeNull();
  });

  it("publishes the newest op from the store when a newer op is written while publish waits in serializeOnStore", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        csRow("cs1", "file", { name: "DOC-1 Launch" }),
        docOpRow("op-1", "cs1", "d1", "ws", doc("A", "B v1"), {
          seq: 1,
          createdAt: 100,
          baseContent: doc("A", "B"),
        }),
      ],
      deletes: [],
    });
    const { wrapper } = createHarness(store);
    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const discardChangeset = vi.fn(async () => {});

    const { result } = renderHook(
      () => {
        const proposals = useDocProposals("d1");
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("A", "B") }),
            saveBody,
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview: vi.fn(),
        });
        return { proposals, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    const staleDraft = result.current.proposals[0]!;

    let releaseLock!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const blocker = serializeOnStore(store, async () => {
      await gate;
      await store.applyBatch({
        upserts: [
          docOpRow("op-2", "cs1", "d1", "ws", doc("A", "B v2"), {
            seq: 2,
            createdAt: 200,
            baseContent: doc("A", "B"),
          }),
        ],
        deletes: [],
      });
    });

    let publishPromise!: Promise<unknown>;
    act(() => {
      publishPromise = result.current.actions.publish(staleDraft);
    });
    releaseLock();
    await blocker;
    await act(async () => {
      await publishPromise;
    });

    expect(saveBody).toHaveBeenCalledWith(expect.objectContaining({ content: doc("A", "B v2") }));
    expect(discardChangeset).toHaveBeenCalledWith("cs1", expect.any(Number), "published");
  });

  it("never reuses or lists a discarded changeset when engine.syncOnce fails after discardChangeset succeeds", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Launch",
          status: "draft",
          ownerMemberId: "m1",
          tags: [],
        }),
        csRow("cs1", "file", { name: "DOC-1 Launch" }),
        docOpRow("op-1", "cs1", "d1", "ws", doc("v1"), {
          seq: 1,
          createdAt: 100,
          baseContent: doc("base"),
        }),
      ],
      deletes: [],
    });
    const failingTransport: ISyncTransport = {
      pull: async () => {
        throw new Error("pull failed");
      },
      bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
      fetchRoot: async () => ({ kind: "gone" }),
      query: async () => null,
      call: async () => {},
      isOnline: () => true,
      watchHeads: () => () => {},
    };
    const engine = createSyncEngine({ store, transport: failingTransport, now: () => 200 });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <SyncContextProvider engine={engine} store={store}>
        {children}
      </SyncContextProvider>
    );
    const discardChangeset = vi.fn(async () => {});

    const { result } = renderHook(
      () => {
        const proposals = useDocProposals("d1");
        const unpublished = useUnpublishedDocs();
        const actions = useDocDraftActions({
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("base") }),
            saveBody: async () => ({ rev: 2 }),
            isConflict: () => false,
          },
          discardChangeset,
          onOpenReview: vi.fn(),
        });
        return { proposals, unpublished, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.proposals).toHaveLength(1));
    await act(async () => {
      await result.current.actions.publish(result.current.proposals[0]!);
    });

    expect(discardChangeset).toHaveBeenCalledWith("cs1", expect.any(Number), "published");
    await waitFor(() => expect(result.current.proposals).toEqual([]), { timeout: 300 });
    expect(result.current.unpublished).toEqual([]);

    await appendToOpenChangeset(
      { engine, store, workspaceId: "w1", userScope: USER_SCOPE },
      "op-next",
      {
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "ws",
        baseRev: 2,
        patch: { contentJson: JSON.stringify(doc("v2")) },
      },
      { source: "file", docId: "d1", name: "DOC-1 Launch" },
    );

    const outbox = await store.listOutbox();
    expect(outbox.map((item) => item.fn)).toEqual([
      "changesets:createChangeset",
      "changesets:appendChangesetOp",
    ]);
    const appendedArgs = outbox[1]?.args as { changesetId?: string } | undefined;
    expect(appendedArgs?.changesetId).not.toBe("cs1");
  });
});
