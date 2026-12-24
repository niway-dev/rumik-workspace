import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider, useDocSplit, type DocSplitDoc } from "../index";
import type { DocMergeClient } from "../doc-merge-deps";

const DOC: DocSplitDoc = { id: "d1", scopeKey: "team:t1", access: "write" };
const heading = (text: string) => ({
  type: "heading",
  attrs: { level: 1 },
  content: [{ type: "text", text }],
});
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const image = { type: "image", attrs: { src: "attachment:a1" } };
const body = (...content: unknown[]) => ({ type: "doc", content });
const BASE = body(para("intro"), heading("One"), para("a"), heading("Two"), image);

const memberRow = (role: string): LocalRow => ({
  table: "members",
  id: "m1",
  scopeKey: "ws",
  rev: 1,
  data: { displayName: "Ana", role, status: "active" },
});

async function setup(
  options: {
    doc?: DocSplitDoc;
    online?: boolean;
    role?: string;
    rows?: LocalRow[];
    device?: boolean;
    flushed?: "clean" | "saved" | "blocked";
  } = {},
) {
  const store = new MemoryLocalStore();
  await store.applyBatch({
    upserts: [memberRow(options.role ?? "member"), ...(options.rows ?? [])],
    deletes: [],
  });
  if (options.device === true) {
    await store.putOfflineDraft({
      docId: "d1",
      scopeKey: "team:t1",
      baseBodyRev: 3,
      baseContent: BASE,
      draftContent: body(para("typed")),
      updatedAt: 1,
    });
  }
  const server = {
    rev: 3,
    content: BASE as unknown,
    comments: [] as unknown[],
    grants: [] as unknown[],
    /** What an answer waits for. */
    hold: Promise.resolve(),
  };
  const calls: Record<string, unknown>[] = [];
  let refusal: unknown = null;
  const client = {
    query: async (ref: unknown) => {
      await server.hold;
      const fn = getFunctionName(ref as never);
      if (fn === "bodies:getBody") return { rev: server.rev, content: server.content };
      if (fn === "comments:listComments") return server.comments;
      if (fn === "docGrants:listDocGrants") return server.grants;
      throw new Error(`unexpected ${fn}`);
    },
    mutation: async (ref: unknown, args: Record<string, unknown>) => {
      expect(getFunctionName(ref as never)).toBe("docs:splitDoc");
      if (refusal !== null) throw refusal;
      calls.push(args);
      await server.hold;
      return { folderId: args.folderId, rev: 4 };
    },
  } as unknown as DocMergeClient;
  const engine = {
    subscribe: () => () => {},
    getStatus: () => ({
      state: "idle",
      pending: 0,
      rejected: 0,
      skippedOps: 0,
      lastSyncedAt: null,
    }),
    syncOnce: vi.fn(async () => {}),
    listOrphanedDrafts: async () => [],
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider
      engine={engine}
      store={store}
      replicaOwner="m1"
      signOutLocal={() => store.clear()}
    >
      {children}
    </SyncContextProvider>
  );
  const editor = {
    current: {
      flush: vi.fn(async () => options.flushed ?? "clean"),
      getContent: vi.fn((): unknown => BASE),
    },
  };
  const onSplit = vi.fn();
  const flushDevice = vi.fn(async () => {});
  const hook = renderHook(
    ({ doc }: { doc: DocSplitDoc }) =>
      useDocSplit({
        client,
        workspaceId: "w1",
        doc,
        online: options.online ?? true,
        memberId: "m1",
        editor,
        flushDevice,
        onSplit,
      }),
    { wrapper, initialProps: { doc: options.doc ?? DOC } },
  );
  const open = async () => {
    await act(async () => hook.result.current.action.onSplit());
    await waitFor(() =>
      expect(
        hook.result.current.dialog.sections ?? hook.result.current.dialog.problem,
      ).toBeDefined(),
    );
  };
  const confirm = () =>
    act(async () => {
      hook.result.current.dialog.onSplit(
        hook.result.current.dialog.sections!.map(({ from, to, heading, title }) => ({
          from,
          to,
          heading,
          title,
        })),
      );
    });
  return {
    hook,
    server,
    calls,
    editor,
    engine,
    onSplit,
    flushDevice,
    open,
    confirm,
    refuse: (error: unknown) => {
      refusal = error;
    },
  };
}

describe("useDocSplit", () => {
  it("lists the sections of the published text with their titles and files", async () => {
    const split = await setup();
    split.server.comments = [{ id: "c1" }];
    await split.open();
    expect(split.editor.current.flush).toHaveBeenCalled();
    expect(split.flushDevice).toHaveBeenCalled();
    expect(split.hook.result.current.dialog).toMatchObject({
      open: true,
      hasComments: true,
      sections: [
        { from: 1, to: 3, title: "One", hasFile: false },
        { from: 3, to: 5, title: "Two", hasFile: true },
      ],
    });
  });

  it("sends ranges, headings, titles, new ids and the revision, never the text", async () => {
    const split = await setup();
    await split.open();
    await split.confirm();
    await waitFor(() => expect(split.onSplit).toHaveBeenCalledWith({ rev: 4, count: 2 }));
    expect(split.calls).toHaveLength(1);
    const [sent] = split.calls;
    expect(sent).toMatchObject({
      workspaceId: "w1",
      docId: "d1",
      baseRev: 3,
      sections: [
        { from: 1, to: 3, heading: "One", title: "One" },
        { from: 3, to: 5, heading: "Two", title: "Two" },
      ],
    });
    const ids = (sent!.sections as { docId: string }[]).map((section) => section.docId);
    expect(new Set([sent!.operationId, sent!.folderId, ...ids]).size).toBe(4);
    expect(JSON.stringify(sent)).not.toContain("intro");
    expect(split.engine.syncOnce).toHaveBeenCalled();
    expect(split.hook.result.current.dialog.open).toBe(false);
  });

  it("shows the new list instead of splitting a doc that changed", async () => {
    const split = await setup();
    await split.open();
    split.server.rev = 9;
    split.server.content = body(heading("Other"), heading("Two"), heading("Three"));
    await split.confirm();
    await waitFor(() =>
      expect(split.hook.result.current.dialog.problem).toBe(
        "This doc changed. Check the list and try again.",
      ),
    );
    expect(split.hook.result.current.dialog.sections?.map((entry) => entry.title)).toEqual([
      "Other",
      "Two",
      "Three",
    ]);
    expect(split.calls).toHaveLength(0);
  });

  it("shows the sentence of a refusal from the server and stays open", async () => {
    const split = await setup();
    await split.open();
    split.refuse(new ConvexError({ code: "TRIAL_LIMIT_REACHED", message: "No room left." }));
    await split.confirm();
    await waitFor(() => expect(split.hook.result.current.dialog.problem).toBe("No room left."));
    expect(split.hook.result.current.dialog.open).toBe(true);
    expect(split.onSplit).not.toHaveBeenCalled();
  });

  it("refuses text that exists only on this device", async () => {
    const split = await setup({ device: true });
    await split.open();
    expect(split.hook.result.current.dialog.problem).toBe(
      "Publish or discard your unpublished changes first.",
    );
    expect(split.hook.result.current.dialog.sections).toBeUndefined();
  });

  it("refuses the member's own draft on the server", async () => {
    const split = await setup({
      rows: [
        {
          table: "changesets",
          id: "cs1",
          scopeKey: "user:m1",
          rev: 1,
          data: { source: "app", status: "open", updatedAt: 1, createdAt: 1, ownerMemberId: "m1" },
        },
        {
          table: "changesetOps",
          id: "op1",
          scopeKey: "user:m1",
          rev: 1,
          data: {
            changesetId: "cs1",
            opType: "update",
            targetKind: "doc",
            targetId: "d1",
            baseRev: 3,
            patch: { contentJson: JSON.stringify(body(para("draft"))) },
          },
        },
      ],
    });
    await split.open();
    expect(split.hook.result.current.dialog.problem).toBe(
      "Publish or discard your unpublished changes first.",
    );
  });

  it("refuses text the editor could not save", async () => {
    const split = await setup({ flushed: "blocked" });
    await split.open();
    expect(split.hook.result.current.dialog.problem).toBe(
      "Save or reload your edits before splitting this doc.",
    );
  });

  it("lists the text of the live session, not the stored body", async () => {
    const split = await setup({ doc: { ...DOC, otSession: { epoch: 1 } } });
    split.editor.current.getContent.mockReturnValue(body(heading("Live one"), heading("Live two")));
    await split.open();
    expect(split.hook.result.current.dialog.sections?.map((entry) => entry.title)).toEqual([
      "Live one",
      "Live two",
    ]);
    await split.confirm();
    await waitFor(() => expect(split.calls).toHaveLength(1));
    expect(split.calls[0]!.baseRev).toBe(3);
  });

  const held = () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { hold, release: () => act(async () => release()) };
  };
  const close = (split: Awaited<ReturnType<typeof setup>>) =>
    act(async () => split.hook.result.current.dialog.onOpenChange(false));

  it("splits nothing when it is closed before the text is read", async () => {
    const split = await setup();
    await split.open();
    const { hold, release } = held();
    split.server.hold = hold;
    await split.confirm();
    await close(split);
    expect(split.hook.result.current.dialog.open).toBe(false);
    await release();
    expect(split.calls).toHaveLength(0);
  });

  it("stays open once the split was sent: closing would look like cancelling it", async () => {
    const split = await setup();
    await split.open();
    const { hold, release } = held();
    const answer = split.calls.push;
    split.calls.push = (...args) => {
      split.server.hold = hold;
      return answer.apply(split.calls, args);
    };
    await split.confirm();
    await waitFor(() => expect(split.calls).toHaveLength(1));
    await close(split);
    expect(split.hook.result.current.dialog).toMatchObject({ open: true, busy: true });
    await release();
    await waitFor(() => expect(split.hook.result.current.dialog.open).toBe(false));
    expect(split.onSplit).toHaveBeenCalledWith({ rev: 4, count: 2 });
  });

  it("never gives the new revision to another doc opened meanwhile", async () => {
    const split = await setup();
    await split.open();
    const { hold, release } = held();
    const answer = split.calls.push;
    split.calls.push = (...args) => {
      split.server.hold = hold;
      return answer.apply(split.calls, args);
    };
    await split.confirm();
    await waitFor(() => expect(split.calls).toHaveLength(1));
    split.hook.rerender({ doc: { ...DOC, id: "d2" } });
    await release();
    await waitFor(() => expect(split.engine.syncOnce).toHaveBeenCalled());
    expect(split.onSplit).not.toHaveBeenCalled();
  });

  it("lets another doc's dialog close while an earlier split is on its way", async () => {
    const split = await setup();
    await split.open();
    const { hold, release } = held();
    const answer = split.calls.push;
    split.calls.push = (...args) => {
      split.server.hold = hold;
      return answer.apply(split.calls, args);
    };
    await split.confirm();
    await waitFor(() => expect(split.calls).toHaveLength(1));
    split.hook.rerender({ doc: { ...DOC, id: "d2" } });
    split.server.hold = Promise.resolve();
    await split.open();
    expect(split.hook.result.current.dialog.open).toBe(true);
    await close(split);
    expect(split.hook.result.current.dialog.open).toBe(false);
    await release();
  });

  it("does not come back when its doc is opened again", async () => {
    const split = await setup();
    await split.open();
    split.hook.rerender({ doc: { ...DOC, id: "d2" } });
    split.hook.rerender({ doc: DOC });
    expect(split.hook.result.current.dialog.open).toBe(false);
  });

  it("knows when the doc is shared with another team", async () => {
    const split = await setup();
    await split.open();
    expect(split.hook.result.current.dialog.shared).toBe(false);
    await close(split);
    split.server.grants = [{ granteeTeamId: "t2", role: "view" }];
    await split.open();
    expect(split.hook.result.current.dialog.shared).toBe(true);
  });

  it("says a doc with one section has nothing to split", async () => {
    const split = await setup();
    split.server.content = body(para("intro"), heading("Only"));
    await split.open();
    expect(split.hook.result.current.dialog.problem).toBe(
      "This doc needs at least 2 sections that start with a main heading.",
    );
  });

  it.each([
    [{ doc: { ...DOC, archivedAt: 1 } }, "This doc is archived."],
    [
      { doc: { ...DOC, access: "edit" as const } },
      "Only people with full access to this doc can change this.",
    ],
    [{ online: false }, "Changing this needs a connection."],
    [
      { doc: { ...DOC, scopeKey: "ws" } },
      "Splitting creates a folder, and only workspace admins can do that here.",
    ],
  ])("is disabled with its reason: %o", async (options, reason) => {
    const split = await setup(options);
    await waitFor(() => expect(split.hook.result.current.action.disabledReason).toBe(reason));
  });

  it("is open to a workspace admin in the workspace scope", async () => {
    const split = await setup({ doc: { ...DOC, scopeKey: "ws" }, role: "admin" });
    await waitFor(() => expect(split.hook.result.current.action.disabledReason).toBeUndefined());
  });
});
