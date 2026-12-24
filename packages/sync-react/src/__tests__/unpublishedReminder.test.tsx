import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  SyncContextProvider,
  consumeUnpublishedReview,
  mergeReviewCopy,
  summarizeUnpublishedDocs,
  unpublishedOriginCopy,
  useUnpublishedDocActions,
  useUnpublishedDocsSummary,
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

describe("unpublished reminder summary, copy and actions", () => {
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

    // Simulate repeated offline typing autosaves within the same minute and online doc metadata ticks.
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

    // Clean publish saves and discards changeset.
    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });
    expect(saveBody).toHaveBeenCalledTimes(1);
    expect(discardChangeset).toHaveBeenCalledWith("cs1");

    // Conflict publish saves NOTHING, queues review handoff, and navigates to the doc.
    saveBody.mockClear();
    discardChangeset.mockClear();
    await act(async () => {
      await result.current.actions.publish(result.current.summary.docs[0]!);
    });
    expect(saveBody).not.toHaveBeenCalled();
    expect(discardChangeset).not.toHaveBeenCalled();
    expect(onOpenDoc).toHaveBeenCalledWith("d2");
    expect(consumeUnpublishedReview("d2")).toMatchObject({
      docId: "d2",
      changesetId: "cs2",
      conflict: expect.objectContaining({ docId: "d2" }),
    });
  });
});
