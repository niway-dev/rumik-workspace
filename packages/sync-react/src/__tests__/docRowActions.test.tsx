import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SyncContextProvider, useDocRowActions } from "../index";
import type { DocsExplorer } from "../docs";
import type { DocMergeClient } from "../doc-merge-deps";

const row = {
  id: "d1",
  number: 1,
  title: "Runbook",
  scopeKey: "team:t1",
};

const explorer = {
  state: "ready",
  memberId: "m1",
  docs: [row],
} as unknown as DocsExplorer;

function setup(options: { online?: boolean; refuse?: string } = {}) {
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  const client = {
    mutation: async (ref: unknown, args: Record<string, unknown>) => {
      const fn = getFunctionName(ref as never);
      if (options.refuse !== undefined) throw new Error(options.refuse);
      calls.push({ fn, args });
    },
  } as unknown as DocMergeClient;
  const syncOnce = vi.fn(async () => {});
  const engine = { subscribe: () => () => {}, syncOnce } as unknown as SyncEngine;
  const store = new MemoryLocalStore();
  const deletes = { deleteDoc: vi.fn(), draftBlockOf: () => null };
  const onFailed = vi.fn();
  const { result } = renderHook(
    () =>
      useDocRowActions({
        client,
        workspaceId: "w1",
        explorer,
        online: options.online ?? true,
        deletes,
        describeError: (error) => (error as Error).message,
        onFailed,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <SyncContextProvider engine={engine} store={store}>
          {children}
        </SyncContextProvider>
      ),
    },
  );
  return { result, calls, syncOnce, deletes, onFailed };
}

describe("useDocRowActions", () => {
  it("renames, moves and deletes an empty folder with live writes, then pulls", async () => {
    const { result, calls, syncOnce } = setup();
    await act(async () => {
      await result.current.onRenameDoc("d1", "New title");
      await result.current.onRenameFolder("f1", "Guides");
      result.current.onMoveDoc("d1", null);
      result.current.onMoveFolder("f1", "f2");
      result.current.onDeleteFolder("f1");
    });
    await waitFor(() => expect(syncOnce).toHaveBeenCalledTimes(5));
    expect(calls).toEqual([
      {
        fn: "docs:updateDoc",
        args: expect.objectContaining({ docId: "d1", patch: { title: "New title" } }),
      },
      {
        fn: "docFolders:updateDocFolder",
        args: expect.objectContaining({ folderId: "f1", name: "Guides" }),
      },
      { fn: "docs:moveDoc", args: expect.objectContaining({ docId: "d1", folderId: null }) },
      {
        fn: "docFolders:updateDocFolder",
        args: expect.objectContaining({ folderId: "f1", parentFolderId: "f2" }),
      },
      { fn: "docFolders:archiveDocFolder", args: expect.objectContaining({ folderId: "f1" }) },
    ]);
  });

  it("rejects a rename with the refusal's words and reports the other refusals", async () => {
    const { result, onFailed } = setup({ refuse: "Folder is not empty" });
    await expect(result.current.onRenameFolder("f1", "x")).rejects.toThrow("Folder is not empty");
    act(() => result.current.onDeleteFolder("f1"));
    await waitFor(() => expect(onFailed).toHaveBeenCalledWith("Folder is not empty"));
    onFailed.mockClear();
    act(() => result.current.onMoveFolder("f1", null));
    await waitFor(() => expect(onFailed).toHaveBeenCalledWith("Folder is not empty"));
  });

  it("hands a doc of the replica to the screen's Delete", () => {
    const { result, deletes } = setup();
    result.current.onDeleteDoc("d1");
    result.current.onDeleteDoc("gone");
    expect(deletes.deleteDoc).toHaveBeenCalledTimes(1);
    expect(deletes.deleteDoc).toHaveBeenCalledWith(
      expect.objectContaining({ id: "d1", key: "DOC-1", access: "write" }),
    );
  });

  it("blocks writes offline", () => {
    const { result } = setup({ online: false });
    expect(result.current.writeBlock).toBe("Changing docs needs a connection.");
  });
});
