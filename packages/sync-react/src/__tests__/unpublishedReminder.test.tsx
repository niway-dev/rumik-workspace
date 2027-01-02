import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  SyncContextProvider,
  clearUnpublishedReview,
  consumeUnpublishedReview,
  mergeReviewCopy,
  queueUnpublishedReview,
  useUnpublishedDocsSummary,
  serializeOnStore,
  useOfflineDraftActions,
  useUnpublishedReviewGuard,
} from "../index";
import {
  toUnpublishedReminderItems,
  unpublishedOriginCopy,
  useUnpublishedDocActions,
} from "../unpublished-docs";
import { useConsumeUnpublishedReview } from "../unpublished-review";
import { readUnpublishedEntries, summarizeUnpublishedDocs } from "../unpublished-summary";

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

describe("unpublished reminder summary, copy and actions", () => {
  beforeEach(() => clearUnpublishedReview());
  afterEach(() => clearUnpublishedReview());

  it("counts by origin and collapses one document with two origins into one document", () => {
    const summary = summarizeUnpublishedDocs([
      {
        docId: "d1",
        title: "Plan Q1",
        origin: "file",
        changesetId: "cs1",
        savedAt: 400,
        state: "ready",
      },
      {
        docId: "d1",
        title: "Plan Q1",
        origin: "offline",
        changesetId: null,
        savedAt: 300,
        state: "ready",
      },
      {
        docId: "d2",
        title: "Support guide",
        origin: "app",
        changesetId: "cs2",
        savedAt: 250,
        state: "ready",
      },
      {
        docId: "d3",
        title: "API spec",
        origin: "agent",
        changesetId: "cs3",
        savedAt: 200,
        state: "ready",
      },
    ]);

    expect(summary.count).toBe(3);
    expect(summary.countsByOrigin).toEqual({ file: 1, app: 1, offline: 1, agent: 1 });
    expect(summary.docs.map((item) => item.docId)).toEqual(["d1", "d2", "d3"]);
    expect(summary.docs[0]).toMatchObject({
      docId: "d1",
      title: "Plan Q1",
      origin: "file",
      origins: ["file", "offline"],
      canOpen: true,
    });
  });

  it("says in the discard question what stays when a document has two origins", () => {
    const base = { docId: "d1", title: "Plan Q1", state: "ready" as const };
    const file = { ...base, origin: "file" as const, changesetId: "cs1", savedAt: 400 };
    const offline = { ...base, origin: "offline" as const, changesetId: null, savedAt: 300 };
    const messageOf = (entries: Parameters<typeof summarizeUnpublishedDocs>[0]) =>
      toUnpublishedReminderItems(summarizeUnpublishedDocs(entries).docs)[0]!.discardConfirmMessage;
    expect(messageOf([file, offline])).toBe(
      `${messageOf([file])} This doc keeps its other changes: ${unpublishedOriginCopy("offline").originLabel}.`,
    );
  });

  it("prefers an actionable entry over a newer syncing or noAccess entry on the same document", () => {
    const summary = summarizeUnpublishedDocs([
      {
        docId: "d1",
        title: "Plan Q1",
        origin: "file",
        changesetId: "cs-syncing",
        savedAt: 500,
        state: "syncing",
      },
      {
        docId: "d1",
        title: "Plan Q1",
        origin: "offline",
        changesetId: null,
        savedAt: 400,
        state: "ready",
      },
      {
        docId: "d2",
        title: "Unavailable document",
        origin: "file",
        changesetId: "cs-blocked",
        savedAt: 350,
        state: "noAccess",
        unreadable: true,
      },
      {
        docId: "d2",
        title: "Accessible spec",
        origin: "agent",
        changesetId: "cs-ready",
        savedAt: 300,
        state: "ready",
      },
    ]);

    expect(summary.docs[0]).toMatchObject({
      docId: "d1",
      origin: "offline",
      changesetId: null,
      state: "ready",
      savedAt: 500,
      origins: ["offline", "file"],
    });
    expect(summary.docs[1]).toMatchObject({
      docId: "d2",
      title: "Accessible spec",
      origin: "agent",
      changesetId: "cs-ready",
      state: "ready",
      canOpen: true,
      origins: ["agent", "file"],
    });
  });

  it.each([
    { name: "there are no drafts", rows: [] },
    {
      name: "the open changeset holds no doc edit",
      rows: [
        row("changesets", "cs1", USER_SCOPE, { status: "open", source: "app" }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          opType: "update",
          targetKind: "issue",
          targetId: "i1",
        }),
      ],
    },
    {
      name: "the changeset with the doc edit is archived",
      rows: [
        row("changesets", "cs1", USER_SCOPE, { status: "open", source: "app", archivedAt: 5 }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
        }),
      ],
    },
  ])("reads only drafts when $name", async ({ rows }) => {
    const base = new MemoryLocalStore();
    await seedBase(base);
    await base.applyBatch({ upserts: rows, deletes: [] });
    const reads: string[] = [];
    const countingStore = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === "listRows") {
          return (table: string, filter?: { scopeKey?: string }) => {
            reads.push(`listRows:${table}`);
            return target.listRows(table, filter);
          };
        }
        if (
          prop === "listOfflineDrafts" ||
          prop === "getAccessState" ||
          prop === "getCursors" ||
          prop === "listOutbox" ||
          prop === "listRejected"
        ) {
          return (...args: unknown[]) => {
            reads.push(String(prop));
            return (target[prop] as (...a: unknown[]) => unknown)(...args);
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    }) as ILocalStore;

    const entries = await readUnpublishedEntries(countingStore);
    expect(entries).toEqual([]);
    expect(reads).toEqual(["listRows:changesets", "listRows:changesetOps", "listOfflineDrafts"]);
  });

  it("hides the title of a document the member can no longer read", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store, ["ws", USER_SCOPE]);
    await store.applyBatch({
      upserts: [
        row("changesets", "cs-secret", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-99 Secret acquisition plan",
          updatedAt: 500,
        }),
        row("changesetOps", "op-secret", USER_SCOPE, {
          changesetId: "cs-secret",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d-secret",
          targetScopeKey: TEAM_B,
          baseRev: 1,
          createdAt: 500,
          patch: { contentJson: JSON.stringify(doc("Top secret text")) },
        }),
      ],
      deletes: [],
    });

    const { wrapper } = createHarness(store);
    const { result } = renderHook(() => useUnpublishedDocsSummary(), { wrapper });
    await waitFor(() => expect(result.current.count).toBe(1));

    expect(result.current.docs[0]).toMatchObject({
      docId: "d-secret",
      title: "Unavailable document",
      state: "noAccess",
      canOpen: false,
    });
    expect(JSON.stringify(result.current)).not.toContain("Secret acquisition plan");
    expect(JSON.stringify(result.current)).not.toContain("Top secret text");
  });

  it("keeps the derived list identity stable and renders zero extra times while typing", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Launch plan",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
          updatedAt: 60_000,
        }),
      ],
      deletes: [],
    });
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Start"),
      draftContent: doc("Start typing 1"),
      updatedAt: 60_100,
    });

    const { wrapper, emit } = createHarness(store);
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders += 1;
        return useUnpublishedDocsSummary();
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.count).toBe(1));
    const initialRef = result.current;
    const initialDocsRef = result.current.docs;
    const rendersAfterLoad = renders;

    for (let step = 2; step <= 6; step += 1) {
      await act(async () => {
        await store.putOfflineDraft({
          docId: "d1",
          scopeKey: "ws",
          baseBodyRev: 1,
          baseContent: doc("Start"),
          draftContent: doc(`Start typing ${step}`),
          updatedAt: 60_100 + step * 500,
        });
        await store.applyBatch({
          upserts: [
            {
              table: "docs",
              id: "d1",
              scopeKey: "ws",
              rev: step,
              data: {
                id: "d1",
                scopeKey: "ws",
                number: 1,
                title: "Launch plan",
                status: "published",
                ownerMemberId: "m1",
                tags: [],
                updatedAt: 60_100 + step * 500,
              },
            },
          ],
          deletes: [],
        });
        emit();
      });
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });

    expect(result.current).toBe(initialRef);
    expect(result.current.docs).toBe(initialDocsRef);
    expect(renders).toBe(rendersAfterLoad);
    expect(JSON.stringify(result.current)).not.toContain("Start typing");
  });

  it("extends mergeReviewCopy with origin labels and discard confirmations for every origin", () => {
    expect(unpublishedOriginCopy("file")).toMatchObject({
      originLabel: "Edited in a file",
      discardConfirmMessage: expect.stringMatching(/Markdown file on your computer/),
    });
    expect(unpublishedOriginCopy("app")).toMatchObject({
      originLabel: "Edited here",
      discardConfirmMessage: expect.stringMatching(/unpublished edits will be removed/),
    });
    expect(unpublishedOriginCopy("offline")).toMatchObject({
      originLabel: "Edited offline",
      discardConfirmMessage: expect.stringMatching(/offline edits/),
    });
    expect(unpublishedOriginCopy("agent")).toMatchObject({
      originLabel: "Proposed by an agent",
      discardConfirmMessage: expect.stringMatching(/Reject this proposal/),
    });
    expect(
      mergeReviewCopy({
        source: "proposal",
        proposalSource: "file",
        conflictCount: 0,
        proposalMetaKeys: [],
      }).originLabel,
    ).toBe("Edited in a file");
  });

  it("publishes clean drafts, opens merge screen on conflict without saving, and confirms discard", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Clean doc",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d2", "ws", {
          number: 2,
          title: "Conflict doc",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs1", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-1 Clean doc",
          updatedAt: 200,
        }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: 200,
          patch: {
            contentJson: JSON.stringify(doc("Mine clean")),
            baseContentJson: JSON.stringify(doc("Base")),
          },
        }),
        row("changesets", "cs2", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-2 Conflict doc",
          updatedAt: 100,
        }),
        row("changesetOps", "op2", USER_SCOPE, {
          changesetId: "cs2",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d2",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: 100,
          patch: {
            contentJson: JSON.stringify(doc("Mine conflict")),
            baseContentJson: JSON.stringify(doc("Base")),
          },
        }),
      ],
      deletes: [],
    });

    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const discardChangeset = vi.fn(async () => {});
    const onOpenDoc = vi.fn();
    const { wrapper } = createHarness(store);

    const { result } = renderHook(
      () => {
        const summary = useUnpublishedDocsSummary();
        const actions = useUnpublishedDocActions({
          workspaceId: "w1",
          online: true,
          deps: {
            loadBody: async (id) =>
              id === "d1"
                ? { rev: 1, content: doc("Base") }
                : { rev: 2, content: doc("Teammate conflict") },
            saveBody,
            isConflict: () => false,
          },
          discardChangeset,
          onOpenDoc,
        });
        return { summary, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.summary.count).toBe(2));

    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });
    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(discardChangeset).toHaveBeenCalledWith("cs1", expect.any(Number), "published");

    await waitFor(() => expect(result.current.summary.count).toBe(1));
    saveBody.mockClear();
    discardChangeset.mockClear();
    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(onOpenDoc).toHaveBeenCalledWith("d2");
    expect(consumeUnpublishedReview("w1", "d2")).toMatchObject({
      workspaceId: "w1",
      docId: "d2",
      changesetId: "cs2",
      conflict: expect.objectContaining({ docId: "d2" }),
    });
  });

  it("opens review instead of saving when publishing an agent proposal with property changes", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Launch plan",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs-agent", USER_SCOPE, {
          status: "open",
          source: "cli",
          name: "docs push: DOC-1",
          updatedAt: 300,
        }),
        row("changesetOps", "op-agent", USER_SCOPE, {
          changesetId: "cs-agent",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: 300,
          patch: {
            title: "Renamed by agent",
            contentJson: JSON.stringify(doc("Agent body")),
            baseContentJson: JSON.stringify(doc("Base")),
          },
        }),
      ],
      deletes: [],
    });

    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const discardChangeset = vi.fn(async () => {});
    const onOpenDoc = vi.fn();
    const { wrapper } = createHarness(store);

    const { result } = renderHook(
      () => {
        const summary = useUnpublishedDocsSummary();
        const actions = useUnpublishedDocActions({
          workspaceId: "w1",
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("Base") }),
            saveBody,
            isConflict: () => false,
          },
          discardChangeset,
          onOpenDoc,
        });
        return { summary, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.summary.count).toBe(1));
    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });

    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(onOpenDoc).toHaveBeenCalledWith("d1");
    expect(consumeUnpublishedReview("w1", "d1")).toMatchObject({
      workspaceId: "w1",
      docId: "d1",
      changesetId: "cs-agent",
      draft: expect.objectContaining({ metaKeys: ["title"] }),
      conflict: expect.objectContaining({ docId: "d1" }),
    });
  });

  it("reports each document id accurately when two publishes run concurrently", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Doc A",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("docs", "d2", "ws", {
          number: 2,
          title: "Doc B",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs1", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-1",
          updatedAt: 200,
        }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: 200,
          patch: {
            contentJson: JSON.stringify(doc("A edit")),
            baseContentJson: JSON.stringify(doc("Base A")),
          },
        }),
        row("changesets", "cs2", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-2",
          updatedAt: 100,
        }),
        row("changesetOps", "op2", USER_SCOPE, {
          changesetId: "cs2",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d2",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: 100,
          patch: {
            contentJson: JSON.stringify(doc("B edit")),
            baseContentJson: JSON.stringify(doc("Base B")),
          },
        }),
      ],
      deletes: [],
    });

    let releaseFirst: (() => void) | null = null;
    const saveBody = vi.fn(async (input: { docId: string }) => {
      if (input.docId === "d1") {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return { rev: 11 };
      }
      return { rev: 22 };
    });
    const onPublished = vi.fn();
    const { wrapper } = createHarness(store);

    const { result } = renderHook(
      () => {
        const summary = useUnpublishedDocsSummary();
        const actions = useUnpublishedDocActions({
          workspaceId: "w1",
          online: true,
          deps: {
            loadBody: async (id) => ({ rev: 1, content: doc(id === "d1" ? "Base A" : "Base B") }),
            saveBody,
            isConflict: () => false,
          },
          discardChangeset: async () => {},
          onOpenDoc: vi.fn(),
          onPublished,
        });
        return { summary, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.summary.count).toBe(2));
    const [itemA, itemB] = result.current.summary.docs;

    let firstPromise: Promise<void> | undefined;
    let secondPromise: Promise<void> | undefined;
    await act(async () => {
      firstPromise = result.current.actions.publish(itemA!);
      await waitFor(() => expect(releaseFirst).not.toBeNull());
      secondPromise = result.current.actions.publish(itemB!);
      releaseFirst!();
      await Promise.all([firstPromise, secondPromise]);
    });

    expect(onPublished).toHaveBeenCalledTimes(2);
    expect(onPublished).toHaveBeenNthCalledWith(1, "d1", 11);
    expect(onPublished).toHaveBeenNthCalledWith(2, "d2", 22);
  });

  it("refuses offline discard when the draft changed after confirmation opened and succeeds on second confirm", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: [
        row("docs", "d1", "ws", {
          number: 1,
          title: "Runbook",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
      ],
      deletes: [],
    });
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Base"),
      draftContent: doc("Offline v1"),
      updatedAt: 1_000,
    });

    const { wrapper } = createHarness(store);
    const { result } = renderHook(
      () => {
        const summary = useUnpublishedDocsSummary();
        const actions = useUnpublishedDocActions({
          workspaceId: "w1",
          online: false,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("Base") }),
            saveBody: async () => ({ rev: 2 }),
            isConflict: () => false,
          },
          discardChangeset: async () => {},
          onOpenDoc: vi.fn(),
        });
        return { summary, actions };
      },
      { wrapper },
    );

    await waitFor(() => expect(result.current.summary.count).toBe(1));

    await act(async () => {
      await result.current.actions.discard(result.current.summary.docs[0]!);
    });
    expect(result.current.actions.pendingDiscardDocId).toBe("d1");

    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Base"),
      draftContent: doc("Offline v2"),
      updatedAt: 2_000,
    });

    await act(async () => {
      await result.current.actions.confirmDiscard();
    });

    expect(await store.getOfflineDraft("d1")).not.toBeNull();
    expect(result.current.actions.pendingDiscardDocId).toBe("d1");
    expect(result.current.actions.errorFor("d1")).toBe(
      "This draft changed after you asked to discard it. Confirm again to discard the newer edits.",
    );

    await act(async () => {
      await result.current.actions.confirmDiscard();
    });

    expect(await store.getOfflineDraft("d1")).toBeNull();
    expect(result.current.actions.pendingDiscardDocId).toBeNull();
  });

  it("keys pending review by workspace and drops it when another workspace or doc opens", () => {
    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "file",
      changesetId: "cs1",
    });

    expect(consumeUnpublishedReview("w2", "d1")).toBeNull();
    expect(consumeUnpublishedReview("w1", "d1")).toMatchObject({
      workspaceId: "w1",
      docId: "d1",
      changesetId: "cs1",
    });

    queueUnpublishedReview({
      workspaceId: "w1",
      docId: "d1",
      origin: "file",
      changesetId: "cs1",
    });
    const { rerender } = renderHook(
      (props: { workspaceId: string; locationKey: string; activeDocId: string | null }) =>
        useUnpublishedReviewGuard(props),
      {
        initialProps: {
          workspaceId: "w1",
          locationKey: "/issues",
          activeDocId: null as string | null,
        },
      },
    );
    rerender({ workspaceId: "w2", locationKey: "/issues", activeDocId: null });
    expect(consumeUnpublishedReview("w1", "d1")).toBeNull();

    queueUnpublishedReview({
      workspaceId: "w2",
      docId: "d1",
      origin: "file",
      changesetId: "cs1",
    });
    rerender({ workspaceId: "w2", locationKey: "/docs?doc=d9", activeDocId: "d9" });
    expect(consumeUnpublishedReview("w2", "d1")).toBeNull();
  });

  it("keeps a review queued for another doc until that doc opens", () => {
    const onReview = vi.fn();
    const { rerender } = renderHook(
      ({ docId }: { docId: string }) => useConsumeUnpublishedReview("w1", docId, onReview),
      { initialProps: { docId: "d1" } },
    );
    queueUnpublishedReview({ workspaceId: "w1", docId: "d2", origin: "file", changesetId: "cs2" });
    expect(onReview).not.toHaveBeenCalled();

    rerender({ docId: "d2" });
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onReview).toHaveBeenCalledWith(expect.objectContaining({ changesetId: "cs2" }));
  });

  it("stores offline text while a publish is still waiting for the network", async () => {
    const store = new MemoryLocalStore();
    await seedBase(store);
    const { wrapper } = createHarness(store);
    const { result } = renderHook(() => useOfflineDraftActions(), { wrapper });

    let finishPublish = () => {};
    const publishing = serializeOnStore(
      store,
      () => new Promise<void>((resolve) => (finishPublish = resolve)),
    );
    void result.current.save({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Base"),
      draftContent: doc("Typed after the connection dropped"),
    });

    await waitFor(async () =>
      expect((await store.getOfflineDraft("d1"))?.draftContent).toEqual(
        doc("Typed after the connection dropped"),
      ),
    );
    finishPublish();
    await publishing;
  });

  const metaKey = "rumik:privateDraft::w1:d1";
  const docRow = row("docs", "d1", "ws", {
    number: 1,
    title: "Launch plan",
    status: "published",
    ownerMemberId: "m1",
    tags: [],
  });

  async function renderActions({ appDraft = false, privateText = false }) {
    const store = new MemoryLocalStore();
    await seedBase(store);
    await store.applyBatch({
      upserts: appDraft
        ? [
            docRow,
            row("changesets", "cs-app", USER_SCOPE, {
              status: "open",
              source: "app",
              name: "DOC-1 Launch plan",
              updatedAt: 100,
            }),
            row("changesetOps", "op-app", USER_SCOPE, {
              changesetId: "cs-app",
              seq: 1,
              opType: "update",
              targetKind: "doc",
              targetId: "d1",
              targetScopeKey: "ws",
              baseRev: 1,
              createdAt: 100,
              patch: {
                contentJson: JSON.stringify(doc("Older text on the server")),
                baseContentJson: JSON.stringify(doc("Base")),
              },
            }),
          ]
        : [docRow],
      deletes: [],
    });
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "ws",
      baseBodyRev: 1,
      baseContent: doc("Base"),
      draftContent: doc("Typed here"),
      updatedAt: 200,
    });
    if (privateText) localStorage.setItem(metaKey, JSON.stringify({ held: true, ref: null }));
    else localStorage.removeItem(metaKey);

    const saveBody = vi.fn(async () => ({ rev: 2 }));
    const onOpenDoc = vi.fn();
    const { wrapper } = createHarness(store);
    const { result } = renderHook(
      () => ({
        summary: useUnpublishedDocsSummary(),
        actions: useUnpublishedDocActions({
          workspaceId: "w1",
          online: true,
          deps: {
            loadBody: async () => ({ rev: 1, content: doc("Base") }),
            saveBody,
            isConflict: () => false,
          },
          discardChangeset: async () => {},
          onOpenDoc,
        }),
      }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.summary.count).toBe(1));
    return { store, result, saveBody, onOpenDoc };
  }

  it("says the person asked for it when publishing offline edits", async () => {
    const { result, saveBody } = await renderActions({});

    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });

    expect(saveBody).toHaveBeenCalledWith(expect.objectContaining({ publish: true }));
  });

  it.each([{ appDraft: false }, { appDraft: true }])(
    "opens the doc instead of publishing while private text is only on this device (%o)",
    async ({ appDraft }) => {
      const { store, result, saveBody, onOpenDoc } = await renderActions({
        appDraft,
        privateText: true,
      });

      await act(async () => {
        await result.current.actions.publish(result.current.summary.docs[0]!);
      });

      expect(saveBody).not.toHaveBeenCalled();
      expect(onOpenDoc).toHaveBeenCalledWith("d1");
      expect(await store.getOfflineDraft("d1")).not.toBeNull();
    },
  );

  it("forgets that the text was private when it is discarded from Home", async () => {
    const { store, result } = await renderActions({ privateText: true });

    await act(async () => {
      await result.current.actions.discard(result.current.summary.docs[0]!);
    });
    await act(async () => {
      await result.current.actions.confirmDiscard();
    });

    expect(await store.getOfflineDraft("d1")).toBeNull();
    expect(localStorage.getItem(metaKey)).toBeNull();
  });
});
