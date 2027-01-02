import { act, renderHook, waitFor } from "@testing-library/react";
import { getFunctionName, makeFunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SyncEngine } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  SyncContextProvider,
  finishChangesetDoc,
  useDocPrivateDraft,
  useOfflineDraft,
  useSyncEngine,
  type DocPrivateDraftDoc,
} from "../index";
import type { DocMergeClient } from "../doc-merge-deps";

const DOC: DocPrivateDraftDoc = {
  id: "d1",
  scopeKey: "ws",
  access: "write",
  editMode: "publish",
};
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const body = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });
const BASE = body("published");

type Draft = { id: string; savedAt: number; content: unknown; base: unknown; open: boolean };

/** The server's drafts as `changesets:saveDocDraft` keeps them, mirrored into the replica by a sync. */
function server(store: MemoryLocalStore) {
  const drafts = new Map<string, Draft>();
  const calls: { fn: string; args: Record<string, unknown> }[] = [];
  let clock = 1000;
  let failWith: unknown = null;

  const save = (args: Record<string, unknown>) => {
    const id = args.changesetId as string;
    const stored = drafts.get(id);
    const expected = args.expectedSavedAt as number | undefined;
    const refuse = (reason: string) =>
      new ConvexError({ code: "CONFLICT", message: reason, reason });
    if (stored === undefined) {
      if (expected !== undefined) throw refuse("DRAFT_MOVED");
    } else if (!stored.open) throw refuse("discarded");
    else if (stored.savedAt !== expected) throw refuse("DRAFT_MOVED");
    clock += 1;
    drafts.set(id, {
      id,
      savedAt: clock,
      content: JSON.parse(args.contentJson as string),
      base:
        stored?.base ??
        (args.baseContentJson === undefined
          ? undefined
          : JSON.parse(args.baseContentJson as string)),
      open: true,
    });
    return { changesetId: id, savedAt: clock };
  };

  const client = {
    query: async () => null,
    mutation: async (ref: unknown, args: Record<string, unknown>) => {
      const fn = getFunctionName(ref as never);
      calls.push({ fn, args });
      if (failWith !== null) throw failWith;
      if (fn === "changesets:saveDocDraft") return save(args);
      if (fn === "changesets:discardChangeset") {
        drafts.get(args.changesetId as string)!.open = false;
        return null;
      }
      throw new Error(`unexpected ${fn}`);
    },
  } as unknown as DocMergeClient;

  const rows = (draft: Draft): [LocalRow, LocalRow] => [
    {
      table: "changesets",
      id: draft.id,
      scopeKey: "user:m1",
      rev: draft.savedAt,
      data: {
        id: draft.id,
        status: draft.open ? "open" : "discarded",
        source: "app",
        name: "Doc",
        updatedAt: draft.savedAt,
      },
    },
    {
      table: "changesetOps",
      id: `op-${draft.id}`,
      scopeKey: "user:m1",
      rev: draft.savedAt,
      data: {
        id: `op-${draft.id}`,
        changesetId: draft.id,
        seq: 1,
        opType: "update",
        targetKind: "doc",
        targetId: "d1",
        targetScopeKey: "ws",
        baseRev: 1,
        createdAt: 1,
        savedAt: draft.savedAt,
        patch: {
          contentJson: JSON.stringify(draft.content),
          baseContentJson: JSON.stringify(draft.base ?? BASE),
        },
      },
    },
  ];

  const pull = async () => {
    const upserts = [...drafts.values()].flatMap(rows);
    if (upserts.length > 0) await store.applyBatch({ upserts, deletes: [] });
  };

  return {
    client,
    drafts,
    calls,
    pull,
    saves: () => calls.filter((call) => call.fn === "changesets:saveDocDraft"),
    open: () => [...drafts.values()].filter((draft) => draft.open),
    fail: (error: unknown) => (failWith = error),
    /** Another device writes the member's draft. */
    elsewhere(id: string, content: unknown) {
      clock += 1;
      drafts.set(id, { id, savedAt: clock, content, base: BASE, open: true });
    },
  };
}

async function setup(
  options: {
    store?: MemoryLocalStore;
    server?: ReturnType<typeof server>;
    doc?: DocPrivateDraftDoc;
    owner?: string;
  } = {},
) {
  const store = options.store ?? new MemoryLocalStore();
  const backend = options.server ?? server(store);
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
    syncOnce: vi.fn(async () => {
      await backend.pull();
      for (const fn of listeners) fn();
    }),
    listOrphanedDrafts: async () => [],
  } as unknown as SyncEngine;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider
      engine={engine}
      store={store}
      replicaOwner={options.owner ?? "m1"}
      signOutLocal={() => store.clear()}
    >
      {children}
    </SyncContextProvider>
  );
  const notices: string[] = [];
  const editor = { current: { flush: vi.fn(async () => "clean") } };
  let renders = 0;
  const hook = renderHook(
    (props: { doc: DocPrivateDraftDoc | null; online: boolean }) => ({
      host: (renders += 1),
      draft: useDocPrivateDraft({
        client: backend.client,
        workspaceId: "w1",
        doc: props.doc,
        online: props.online,
        editor,
        onNotify: (message) => notices.push(message),
      }),
      device: useOfflineDraft("d1"),
      sync: useSyncEngine(),
    }),
    {
      wrapper,
      initialProps: { doc: (options.doc ?? DOC) as DocPrivateDraftDoc | null, online: true },
    },
  );
  // A live doc that holds private text must never look free to merge, not even on the first render.
  const held = hook.result.current.draft.holdsDevice;
  await waitFor(() => expect(hook.result.current.draft.ready).toBe(true));
  const type = (content: unknown) =>
    act(async () => {
      hook.result.current.draft.typed({ content, rev: 1, publishedBase: BASE });
    });
  const blur = (content: unknown) =>
    act(async () => {
      await hook.result.current.draft.save({ content, rev: 1, publishedBase: BASE });
      await hook.result.current.draft.flush();
    });
  return {
    store,
    server: backend,
    engine,
    hook,
    notices,
    editor,
    type,
    blur,
    held,
    renders: () => renders,
  };
}

const deviceText = async (store: MemoryLocalStore) =>
  (await store.getOfflineDraft("d1"))?.draftContent;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("useDocPrivateDraft", () => {
  it("writes typed text to the device without a server call per keystroke", async () => {
    const t = await setup();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    for (let index = 1; index <= 20; index += 1) {
      await t.type(body(`typed ${index}`));
      await act(() => vi.advanceTimersByTimeAsync(2_000));
    }
    expect(await deviceText(t.store)).toEqual(body("typed 20"));
    expect(t.server.saves()).toHaveLength(0);
    await act(() => vi.advanceTimersByTimeAsync(25_000));
    expect(t.server.saves().length).toBeLessThanOrEqual(2);
    expect(t.server.open()[0]?.content).toEqual(body("typed 20"));
  });

  it("renders the host once for a run of keystrokes, not once per keystroke", async () => {
    const t = await setup();
    vi.useFakeTimers();
    const before = t.renders();
    for (let index = 1; index <= 10; index += 1) await t.type(body(`typed ${index}`));
    expect(t.hook.result.current.draft.status).toBe("saving");
    expect(t.renders() - before).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(t.hook.result.current.draft.status).toBe("saved");
    const saved = t.renders();
    await t.type(body("typed again"));
    expect(t.hook.result.current.draft.status).toBe("saving");
    expect(t.renders() - saved).toBe(1);
  });

  it("copies on blur, removes the device copy once the replica has the draft, and reuses it", async () => {
    const t = await setup();
    await t.blur(body("one"));
    await waitFor(async () => expect(await deviceText(t.store)).toBeUndefined());
    await t.blur(body("two"));
    await waitFor(() => expect(t.server.saves()).toHaveLength(2));
    expect(t.server.open()).toHaveLength(1);
    expect(t.server.open()[0]?.content).toEqual(body("two"));
    expect(t.hook.result.current.draft.status).toBe("saved");
  });

  it("keeps the device copy when the replica never received the draft", async () => {
    const t = await setup();
    vi.mocked(t.engine.syncOnce).mockImplementation(async () => {});
    await t.blur(body("one"));
    await waitFor(() => expect(t.server.saves()).toHaveLength(1));
    expect(await deviceText(t.store)).toEqual(body("one"));
  });

  it("keeps text typed while the copy runs", async () => {
    const t = await setup();
    const pull = vi.mocked(t.engine.syncOnce).getMockImplementation()!;
    vi.mocked(t.engine.syncOnce).mockImplementationOnce(async () => {
      t.hook.result.current.draft.typed({ content: body("newer"), rev: 1, publishedBase: BASE });
      await t.hook.result.current.draft.flushDevice();
      await pull();
    });
    await t.blur(body("one"));
    expect(await deviceText(t.store)).toEqual(body("newer"));
  });

  it("publishes nothing from the device while offline, and copies on reconnect", async () => {
    const t = await setup();
    t.hook.rerender({ doc: DOC, online: false });
    await t.blur(body("offline text"));
    expect(t.server.calls).toHaveLength(0);
    t.hook.rerender({ doc: DOC, online: true });
    await waitFor(() => expect(t.server.saves()).toHaveLength(1));
    expect(t.server.calls.every((call) => call.fn === "changesets:saveDocDraft")).toBe(true);
  });

  it("copies a draft the tab closed before it could copy, when the doc opens again", async () => {
    const first = await setup();
    first.hook.rerender({ doc: DOC, online: false });
    await first.type(body("left behind"));
    await act(() => first.hook.result.current.draft.flushDevice());
    first.hook.unmount();

    const second = await setup({ store: first.store, server: first.server });
    await waitFor(() => expect(second.server.open()[0]?.content).toEqual(body("left behind")));
  });

  it("copies when the person leaves the doc", async () => {
    const t = await setup();
    await t.type(body("leaving"));
    t.hook.rerender({ doc: null, online: true });
    await waitFor(() => expect(t.server.open()[0]?.content).toEqual(body("leaving")));
  });

  it("copies when the page is hidden", async () => {
    const t = await setup();
    await t.type(body("hidden"));
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(t.server.open()[0]?.content).toEqual(body("hidden")));
  });

  it("keeps a second draft when another device saved this one, and says so", async () => {
    const t = await setup();
    await t.blur(body("mine"));
    await waitFor(() => expect(t.server.open()).toHaveLength(1));
    const id = t.server.open()[0]!.id;
    t.server.elsewhere(id, body("other device"));
    await t.blur(body("mine, continued"));
    await waitFor(() => expect(t.server.open()).toHaveLength(2));
    expect(t.server.open().map((draft) => draft.content)).toEqual([
      body("other device"),
      body("mine, continued"),
    ]);
    expect(t.notices).toEqual([expect.stringContaining("second draft")]);
  });

  it("keeps the text on the device when access was lost", async () => {
    const t = await setup();
    t.server.fail(new ConvexError({ code: "FORBIDDEN", message: "No write access" }));
    await t.blur(body("no access"));
    await waitFor(() => expect(t.notices).toHaveLength(1));
    expect(await deviceText(t.store)).toEqual(body("no access"));
  });

  it("discard removes the draft and the device copy, and no pending copy brings it back", async () => {
    const t = await setup();
    await t.blur(body("one"));
    await waitFor(() => expect(t.server.open()).toHaveLength(1));
    await t.type(body("unwanted"));
    const epoch = t.hook.result.current.draft.epoch;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(() => t.hook.result.current.draft.discard());
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(t.server.open()).toHaveLength(0);
    // The member threw it away: the server is not told it was published.
    const discards = t.server.calls.filter((c) => c.fn === "changesets:discardChangeset");
    expect(discards).toHaveLength(1);
    expect(discards[0]!.args).not.toHaveProperty("reason");
    expect(await deviceText(t.store)).toBeUndefined();
    expect(t.hook.result.current.draft.epoch).toBeGreaterThan(epoch);
  });

  it("publish gets the draft with the newest text, after flushing the editor", async () => {
    const t = await setup();
    await t.type(body("to publish"));
    let published: unknown;
    await act(() =>
      t.hook.result.current.draft.withServerDraft(async (draft) => {
        published = draft.content;
      }),
    );
    expect(t.editor.current.flush).toHaveBeenCalled();
    expect(published).toEqual(body("to publish"));
  });

  it("switching the mode off keeps the text a private draft and remounts the editor", async () => {
    const t = await setup();
    await t.type(body("still private"));
    await act(() => t.hook.result.current.draft.flushDevice());
    const epoch = t.hook.result.current.draft.epoch;
    t.hook.rerender({ doc: { ...DOC, editMode: "live" }, online: true });
    expect(t.hook.result.current.draft.active).toBe(true);
    await waitFor(() => expect(t.hook.result.current.draft.active).toBe(false));
    expect(t.server.open()[0]?.content).toEqual(body("still private"));
    expect(await deviceText(t.store)).toBeUndefined();
    expect(t.hook.result.current.draft.epoch).toBeGreaterThan(epoch);
  });

  it("a reload after the mode went off still keeps text typed online private", async () => {
    const first = await setup();
    vi.mocked(first.engine.syncOnce).mockImplementation(async () => {});
    await first.blur(body("typed online"));
    first.hook.unmount();

    const second = await setup({
      store: first.store,
      server: first.server,
      doc: { ...DOC, editMode: "live" },
    });
    expect(second.held).toBe(true);
    await waitFor(() => expect(second.hook.result.current.draft.active).toBe(false));
    expect(second.server.open()[0]?.content).toEqual(body("typed online"));
  });

  it("leaves text typed only offline to the live merge when the mode went off", async () => {
    const t = await setup();
    t.hook.rerender({ doc: DOC, online: false });
    await t.blur(body("typed offline"));
    t.hook.rerender({ doc: { ...DOC, editMode: "live" }, online: true });
    await waitFor(() => expect(t.hook.result.current.draft.active).toBe(false));
    expect(t.server.calls).toHaveLength(0);
    expect(await deviceText(t.store)).toEqual(body("typed offline"));
  });

  it("a discard keeps both texts when another device saved since", async () => {
    const t = await setup();
    await t.blur(body("mine"));
    await waitFor(() => expect(t.hook.result.current.draft.serverDraft).not.toBeNull());
    const id = t.server.open()[0]!.id;
    t.server.elsewhere(id, body("newer"));
    t.server.fail(new ConvexError({ code: "CONFLICT", message: "moved", reason: "DRAFT_MOVED" }));
    await t.type(body("mine again"));
    await act(() => t.hook.result.current.draft.flushDevice());

    await act(async () => {
      await expect(t.hook.result.current.draft.discard()).rejects.toThrow(/changed after/);
    });
    expect(t.server.open()[0]!.content).toEqual(body("newer"));
    expect((await t.store.getOfflineDraft("d1"))?.draftContent).toEqual(body("mine again"));
  });

  it("loads the body again once the draft on screen was published and discarded", async () => {
    const t = await setup();
    await t.blur(body("mine"));
    await waitFor(() => expect(t.hook.result.current.draft.serverDraft).not.toBeNull());
    const before = t.hook.result.current.draft.epoch;

    await act(() =>
      t.hook.result.current.draft.withServerDraft((draft) =>
        finishChangesetDoc({
          store: t.store,
          reader: { touch: () => {} } as never,
          engine: t.engine,
          changesetId: draft.changesetId,
          docId: "d1",
          opId: draft.opId,
          savedAt: draft.savedAt,
          discardChangeset: async (changesetId) => {
            await t.server.client.mutation(
              makeFunctionReference<"mutation">("changesets:discardChangeset"),
              { changesetId },
            );
          },
        }),
      ),
    );

    expect(t.hook.result.current.draft.epoch).toBeGreaterThan(before);
  });

  it("does not publish an older text while this device waits for the newest one", async () => {
    const t = await setup();
    await t.blur(body("one"));
    await waitFor(() => expect(t.hook.result.current.draft.serverDraft).not.toBeNull());
    vi.mocked(t.engine.syncOnce).mockImplementation(async () => {});
    await t.type(body("two"));
    const publish = vi.fn(async () => {});

    await act(async () => {
      await expect(t.hook.result.current.draft.withServerDraft(publish)).rejects.toThrow(
        /still syncing/,
      );
    });

    expect(publish).not.toHaveBeenCalled();
    expect(await deviceText(t.store)).toEqual(body("two"));
  });

  it("starts a new draft, with no notice, when typing goes on after a publish", async () => {
    const t = await setup();
    await t.type(body("first"));
    const before = t.hook.result.current.draft.epoch;
    await act(() =>
      t.hook.result.current.draft.withServerDraft(async (draft) => {
        t.server.drafts.get(draft.changesetId)!.open = false;
        await t.engine.syncOnce();
      }),
    );
    await waitFor(() => expect(t.hook.result.current.draft.epoch).toBeGreaterThan(before));

    await t.blur(body("first, continued"));

    await waitFor(() => expect(t.server.open()).toHaveLength(1));
    expect(t.notices).toEqual([]);
  });

  it("keeps one draft when typing goes on after another device changed it", async () => {
    const t = await setup();
    await t.blur(body("mine"));
    await waitFor(() => expect(t.hook.result.current.draft.serverDraft).not.toBeNull());
    const before = t.hook.result.current.draft.epoch;
    t.server.elsewhere(t.server.open()[0]!.id, body("other device"));
    await act(async () => void (await t.engine.syncOnce()));
    await waitFor(() => expect(t.hook.result.current.draft.epoch).toBeGreaterThan(before));

    await t.blur(body("other device, continued"));

    await waitFor(() => expect(t.server.saves()).toHaveLength(2));
    expect(t.server.open().map((draft) => draft.content)).toEqual([
      body("other device, continued"),
    ]);
    expect(t.notices).toEqual([]);
  });

  it.each([
    { from: "the open doc", next: DOC },
    { from: "a doc left before", next: null },
  ])("stops copying $from once the screen is gone: the account may change", async ({ next }) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const t = await setup();
    t.server.fail(new Error("Unauthenticated"));
    await t.blur(body("private"));
    t.hook.rerender({ doc: next, online: true });
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await act(async () => t.hook.unmount());
    await vi.advanceTimersByTimeAsync(1_000);
    const sent = t.server.saves().length;

    await vi.advanceTimersByTimeAsync(600_000);

    expect(t.server.saves()).toHaveLength(sent);
    expect(await deviceText(t.store)).toEqual(body("private"));
  });

  it("does not read the private mark of another account on this device", async () => {
    const first = await setup();
    vi.mocked(first.engine.syncOnce).mockImplementation(async () => {});
    await first.blur(body("typed by m1"));
    first.hook.unmount();

    const store = new MemoryLocalStore();
    await store.putOfflineDraft((await first.store.getOfflineDraft("d1"))!);
    const second = await setup({ store, owner: "m2", doc: { ...DOC, editMode: "live" } });

    expect(second.held).toBe(false);
  });

  it("forgets the private marks when signing out empties the device", async () => {
    const first = await setup();
    vi.mocked(first.engine.syncOnce).mockImplementation(async () => {});
    await first.blur(body("before"));
    const left = (await first.store.getOfflineDraft("d1"))!;
    await act(() => first.hook.result.current.sync.signOutLocal());
    first.hook.unmount();

    await first.store.putOfflineDraft(left);
    const second = await setup({ store: first.store, doc: { ...DOC, editMode: "live" } });

    expect(second.held).toBe(false);
  });

  it("does nothing for a live doc", async () => {
    const t = await setup();
    t.hook.rerender({ doc: { ...DOC, id: "d2", editMode: "live" }, online: true });
    expect(t.hook.result.current.draft.active).toBe(false);
    expect(t.server.calls).toHaveLength(0);
  });
});
