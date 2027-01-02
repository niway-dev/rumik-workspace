import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { createSyncEngine } from "@rumik/application/sync";
import type { MarkdownCodec } from "@rumik/domain/docs";
import { TransportError, type ISyncTransport, type LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import {
  NOTE_BODY_LIMIT_BYTES,
  SyncContextProvider,
  noteBodySize,
  noteDraftExport,
  useNoteActions,
  useNoteBody,
  useNoteSearch,
  useNotes,
  useOfflineNoteMerge,
  useOrphanedNoteDrafts,
  useSyncEngine,
  type NoteServer,
} from "../index";

const SCOPE = "user:m1";
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });
const textOf = (blocks: Record<string, unknown>[]) =>
  blocks
    .map((b) => ((b.content as { text: string }[] | undefined) ?? []).map((t) => t.text).join(""))
    .join("\n\n");
const codec: MarkdownCodec = {
  toMarkdown: textOf,
  toBlocks: (markdown) =>
    markdown === "" ? [{ type: "paragraph" }] : markdown.split("\n\n").map(para),
};

function transport(online: () => boolean): ISyncTransport {
  return {
    pull: async ({ clientAccessVersion }) => ({
      kind: "ok",
      accessVersion: clientAccessVersion,
      scopes: [],
    }),
    bootstrap: async () => ({ startSeq: 0, rows: [], next: null }),
    fetchRoot: async () => ({ kind: "gone" }),
    query: async () => null,
    call: async () => {
      if (!online()) throw new TransportError("OFFLINE", "You are offline");
    },
    isOnline: online,
    watchHeads: () => () => {},
  };
}

async function harness(options: { online?: boolean } = {}) {
  const state = { online: options.online ?? false };
  const store = new MemoryLocalStore();
  await store.setAccessState({ accessVersion: 1, scopes: [SCOPE] });
  await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: SCOPE, seq: 0 } });
  // Never started: the writes queue in the outbox and no sync round runs on its own.
  const engine = createSyncEngine({
    store,
    transport: transport(() => state.online),
    now: () => 100,
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SyncContextProvider engine={engine} store={store}>
      {children}
    </SyncContextProvider>
  );
  return { store, engine, state, wrapper };
}

const noteRow = (id: string, data: Record<string, unknown> = {}): LocalRow => ({
  table: "notes",
  id,
  scopeKey: SCOPE,
  rev: 1,
  data: { id, title: id, mode: "quick", tags: [], createdAt: 1, updatedAt: 1, ...data },
});

function fakeServer(initial: { rev: number; content: unknown } | null) {
  let body = initial;
  let connected = true;
  const saves: { noteId: string; baseRev: number; content: unknown; operationId: string }[] = [];
  const server: NoteServer = {
    isConnected: () => connected,
    getNoteBody: async () => body,
    saveNoteBody: async (args) => {
      if (args.baseRev !== (body?.rev ?? 0)) throw new Error("The note changed");
      saves.push(args);
      body = { rev: args.baseRev + 1, content: args.content };
      return { rev: body.rev };
    },
  };
  return {
    server,
    saves,
    body: () => body,
    setBody: (next: typeof body) => (body = next),
    setConnected: (value: boolean) => (connected = value),
  };
}

describe("useNotes and useNoteSearch", () => {
  it("lists live notes newest edit first and hides archived ones", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({
      upserts: [
        noteRow("old", { updatedAt: 10 }),
        noteRow("new", { updatedAt: 30 }),
        noteRow("gone", { updatedAt: 99, archivedAt: 50 }),
        noteRow("mid", { updatedAt: 20 }),
      ],
      deletes: [],
    });
    const { result } = renderHook(() => useNotes(), { wrapper });
    await waitFor(() => expect(result.current?.map((n) => n.id)).toEqual(["new", "mid", "old"]));
  });

  it("searches title and excerpt on the replica, by word prefix", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({
      upserts: [
        noteRow("a", { title: "Weekly sync", excerpt: "roadmap discussion" }),
        noteRow("b", { title: "Groceries", excerpt: "milk and bread" }),
      ],
      deletes: [],
    });
    const { result } = renderHook(() => useNoteSearch("roadm"), { wrapper });
    await waitFor(() => expect(result.current.hits?.map((n) => n.id)).toEqual(["a"]));
  });

  it("keeps the last answered rows while the next query is read", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({
      upserts: [noteRow("a", { title: "meeting" })],
      deletes: [],
    });
    const seen: (string[] | undefined)[] = [];
    const { result, rerender } = renderHook(
      ({ query }) => {
        const hits = useNoteSearch(query).hits?.map((note) => note.id);
        if (query !== "") seen.push(hits);
        return hits;
      },
      { wrapper, initialProps: { query: "" } },
    );

    rerender({ query: "m" });
    await waitFor(() => expect(result.current).toEqual(["a"]));
    rerender({ query: "me" });
    expect(result.current).toEqual(["a"]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(seen).not.toContainEqual([]);

    rerender({ query: "zzz" });
    await waitFor(() => expect(result.current).toEqual([]));

    rerender({ query: "" });
    expect(result.current).toBeUndefined();
    rerender({ query: "meet" });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual(["a"]));
  });

  it("refreshes search results when a cached note body changes", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({
      upserts: [noteRow("a", { title: "Weekly sync", excerpt: "short" })],
      deletes: [],
    });
    const { result } = renderHook(
      () => ({ hits: useNoteSearch("needleword").hits, engine: useSyncEngine() }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.hits).toEqual([]));
    await store.applyBatch({
      upserts: [
        {
          table: "bodies",
          id: "a",
          scopeKey: SCOPE,
          rev: 1,
          data: {
            rootId: "a",
            rev: 1,
            headRev: 1,
            schemaVersion: 1,
            content: doc("needleword"),
          },
        },
      ],
      deletes: [],
    });
    act(() => result.current.engine.reader.touch(["bodies"]));
    await waitFor(() => expect(result.current.hits?.map((n) => n.id)).toEqual(["a"]));
  });

  it("reports the read it is waiting for, also after a query with no rows", async () => {
    const { wrapper } = await harness();
    const { result, rerender } = renderHook(({ query }) => useNoteSearch(query), {
      wrapper,
      initialProps: { query: "absent" },
    });
    expect(result.current).toEqual({ hits: undefined, loading: true });
    await waitFor(() => expect(result.current).toEqual({ hits: [], loading: false }));
    rerender({ query: "other" });
    expect(result.current).toEqual({ hits: [], loading: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    rerender({ query: "" });
    expect(result.current).toEqual({ hits: undefined, loading: false });
  });

  it("drops the rows of an earlier query when a read fails, and keeps its own rows", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("a", { title: "meeting" })], deletes: [] });
    const search = store.searchNotes.bind(store);
    let failing = false;
    const spy = vi.spyOn(store, "searchNotes").mockImplementation(async (query) => {
      if (failing) throw new Error("read failed");
      return search(query);
    });
    const { result, rerender } = renderHook(
      ({ query }) => ({ ...useNoteSearch(query), engine: useSyncEngine() }),
      { wrapper, initialProps: { query: "meet" } },
    );
    await waitFor(() => expect(result.current.hits?.map((n) => n.id)).toEqual(["a"]));

    failing = true;
    const reads = spy.mock.calls.length;
    await act(async () => {
      result.current.engine.reader.touch(["notes"]);
    });
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(reads));
    expect(result.current.hits?.map((n) => n.id)).toEqual(["a"]);

    rerender({ query: "meeti" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.hits).toBeUndefined();
  });
});

describe("noteBodySize", () => {
  it("measures the JSON bytes and flags near and over the cap without trimming", () => {
    expect(noteBodySize(doc("hi")).nearLimit).toBe(false);
    const huge = doc("x".repeat(NOTE_BODY_LIMIT_BYTES));
    const size = noteBodySize(huge);
    expect(size.overLimit).toBe(true);
    expect(size.nearLimit).toBe(true);
    const near = noteBodySize(doc("x".repeat(Math.floor(NOTE_BODY_LIMIT_BYTES * 0.95))));
    expect(near).toMatchObject({ nearLimit: true, overLimit: false });
  });
});

describe("useNoteActions", () => {
  it("creates a note offline: optimistic row, queued createNote and a base-0 draft", async () => {
    const { store, wrapper } = await harness();
    const { server } = fakeServer(null);
    const { result } = renderHook(() => useNoteActions("w1", server, () => 500), { wrapper });
    // The scope list is read asynchronously.
    await waitFor(async () => {
      await expect(
        result.current.createNote({ title: "Idea", content: doc("spoken") }),
      ).resolves.toBeDefined();
    });

    const [item] = await store.listOutbox();
    expect(item).toMatchObject({ fn: "notes:createNote", scopeKey: SCOPE });
    expect(item?.args).toMatchObject({ workspaceId: "w1", title: "Idea", mode: "quick" });
    expect(item?.args.operationId).toBe(item?.operationId);
    const noteId = item?.args.noteId as string;
    expect(noteId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await store.getRow("notes", noteId))?.data).toMatchObject({
      title: "Idea",
      updatedAt: 500,
    });
    expect(await store.getOfflineNoteDraft(noteId)).toMatchObject({
      scopeKey: SCOPE,
      baseBodyRev: 0,
      baseContent: "",
      draftContent: doc("spoken"),
    });
  });

  it("queues updateNote and archiveNote with an optimistic row", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const { server } = fakeServer(null);
    const { result } = renderHook(() => useNoteActions("w1", server, () => 700), { wrapper });

    await act(async () => {
      await result.current.updateNote("n1", { title: "Renamed" });
      await result.current.archiveNote("n1");
    });

    expect((await store.listOutbox()).map((item) => item.fn)).toEqual([
      "notes:updateNote",
      "notes:archiveNote",
    ]);
    expect((await store.getRow("notes", "n1"))?.data).toMatchObject({
      title: "Renamed",
      archivedAt: 700,
    });
  });

  it("saves online over the base revision, and keeps a draft offline or on refusal", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 1, content: doc("a") });
    const { result } = renderHook(() => useNoteActions("w1", fake.server), { wrapper });
    await waitFor(() => expect(result.current).toBeDefined());

    const online = await result.current.saveNoteBody({
      noteId: "n1",
      content: doc("a", "b"),
      baseRev: 1,
      baseContent: doc("a"),
    });
    expect(online).toEqual({ mode: "saved", rev: 2 });
    expect(fake.saves).toHaveLength(1);
    expect(await store.getOfflineNoteDraft("n1")).toBeNull();

    fake.setConnected(false);
    const offline = await result.current.saveNoteBody({
      noteId: "n1",
      content: doc("a", "b", "c"),
      baseRev: 2,
      baseContent: doc("a", "b"),
    });
    expect(offline).toMatchObject({ mode: "draft", reason: "offline" });
    // A later save while a draft exists replaces the text and keeps the first base.
    const again = await result.current.saveNoteBody({
      noteId: "n1",
      content: doc("a", "b", "c", "d"),
      baseRev: 2,
      baseContent: doc("a", "b", "c"),
    });
    expect(again).toMatchObject({ mode: "draft", reason: "pending" });
    expect(await store.getOfflineNoteDraft("n1")).toMatchObject({
      baseBodyRev: 2,
      baseContent: doc("a", "b"),
      draftContent: doc("a", "b", "c", "d"),
    });
  });

  it("keeps the saved body so the note reopens offline at the revision just written", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 1, content: doc("a") });
    const { result } = renderHook(() => useNoteActions("w1", fake.server), { wrapper });
    await waitFor(() => expect(result.current).toBeDefined());

    await result.current.saveNoteBody({
      noteId: "n1",
      content: doc("a", "b"),
      baseRev: 1,
      baseContent: doc("a"),
    });

    const offline = renderHook(() => useNoteBody("n1", fake.server, false), { wrapper });
    await waitFor(() =>
      expect(offline.result.current).toMatchObject({
        status: "ready",
        source: "cache",
        content: doc("a", "b"),
        baseRev: 2,
      }),
    );
  });

  it("never drops text over the cap: it stays as the draft and says so", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 1, content: doc("a") });
    const { result } = renderHook(() => useNoteActions("w1", fake.server), { wrapper });
    await waitFor(() => expect(result.current).toBeDefined());
    const huge = doc("x".repeat(NOTE_BODY_LIMIT_BYTES));

    const outcome = await result.current.saveNoteBody({
      noteId: "n1",
      content: huge,
      baseRev: 1,
      baseContent: doc("a"),
    });

    expect(outcome).toMatchObject({ mode: "draft", reason: "refused", overLimit: true });
    expect(fake.saves).toEqual([]);
    expect((await store.getOfflineNoteDraft("n1"))?.draftContent).toEqual(huge);
  });
});

describe("useNoteBody", () => {
  it("fetches online and stores the body so it opens offline", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 3, content: doc("server text") });

    const online = renderHook(() => useNoteBody("n1", fake.server, true), { wrapper });
    await waitFor(() =>
      expect(online.result.current).toMatchObject({
        status: "ready",
        source: "server",
        baseRev: 3,
      }),
    );
    online.unmount();

    const offline = renderHook(() => useNoteBody("n1", fake.server, false), { wrapper });
    await waitFor(() =>
      expect(offline.result.current).toMatchObject({
        status: "ready",
        source: "cache",
        content: doc("server text"),
        baseRev: 3,
      }),
    );
  });

  it("says unavailable for a note never fetched on this device while offline", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1", { excerpt: "from device A" })], deletes: [] });
    const fake = fakeServer({ rev: 1, content: doc("a") });
    const { result } = renderHook(() => useNoteBody("n1", fake.server, false), { wrapper });
    await waitFor(() => expect(result.current).toEqual({ status: "unavailable" }));
  });

  it("opens the member's draft over the server body, with the base it was typed from", async () => {
    const { store, wrapper } = await harness();
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: SCOPE,
      baseBodyRev: 2,
      baseContent: doc("base"),
      draftContent: doc("base", "typed offline"),
      updatedAt: 1,
    });
    const fake = fakeServer({ rev: 2, content: doc("base") });
    const { result } = renderHook(() => useNoteBody("n1", fake.server, true), { wrapper });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        status: "ready",
        source: "draft",
        hasDraft: true,
        baseRev: 2,
        baseContent: doc("base"),
        content: doc("base", "typed offline"),
      }),
    );
  });

  it("opens a note created offline as an empty new body", async () => {
    const { wrapper, store } = await harness();
    const fake = fakeServer(null);
    const { result: actions } = renderHook(() => useNoteActions("w1", fake.server), { wrapper });
    let noteId = "";
    await waitFor(async () => {
      noteId = (await actions.current.createNote()).noteId;
    });
    expect(await store.getOfflineNoteDraft(noteId)).toBeNull();
    const { result } = renderHook(() => useNoteBody(noteId, fake.server, false), { wrapper });
    await waitFor(() =>
      expect(result.current).toMatchObject({ status: "ready", source: "new", baseRev: 0 }),
    );
  });
});

describe("useNoteBody when the replica misbehaves", () => {
  it("still shows the body the server confirmed when the cache write fails", async () => {
    const { store, wrapper } = await harness({ online: true });
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 3, content: doc("fresh") });
    const apply = store.applyBatch.bind(store);
    store.applyBatch = async (batch) => {
      if (batch.upserts.some((row) => row.table === "bodies")) throw new Error("disk full");
      return await apply(batch);
    };
    const { result } = renderHook(() => useNoteBody("n1", fake.server, true), { wrapper });
    await waitFor(() =>
      expect(result.current).toMatchObject({
        status: "ready",
        source: "server",
        content: doc("fresh"),
        baseRev: 3,
      }),
    );
  });

  it("does not stay loading when the replica cannot be read", async () => {
    const { store, wrapper } = await harness();
    store.getRow = async () => {
      throw new Error("replica gone");
    };
    const fake = fakeServer({ rev: 1, content: doc("a") });
    const { result } = renderHook(() => useNoteBody("n1", fake.server, false), { wrapper });
    await waitFor(() => expect(result.current.status).not.toBe("loading"));
  });
});

describe("useNoteBody after a merge", () => {
  it("shows the merged body, not the one loaded before the draft was published", async () => {
    const { store, wrapper } = await harness({ online: true });
    await store.applyBatch({ upserts: [noteRow("n1")], deletes: [] });
    const fake = fakeServer({ rev: 1, content: doc("a") });
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: SCOPE,
      baseBodyRev: 1,
      baseContent: doc("a"),
      draftContent: doc("a", "typed offline"),
      updatedAt: 5,
    });
    const body = renderHook(
      () => ({ body: useNoteBody("n1", fake.server, true), sync: useSyncEngine() }),
      { wrapper },
    );
    await waitFor(() => expect(body.result.current.body).toMatchObject({ source: "draft" }));

    // The reconnect merge publishes the draft and removes it.
    fake.setBody({ rev: 2, content: doc("a", "typed offline") });
    await act(async () => {
      await store.deleteOfflineNoteDraft("n1");
      body.result.current.sync.reader.touch(["$offlineNoteDrafts"]);
    });

    await waitFor(() =>
      expect(body.result.current.body).toMatchObject({
        status: "ready",
        source: "server",
        content: doc("a", "typed offline"),
        baseRev: 2,
      }),
    );
  });
});

describe("useOfflineNoteMerge", () => {
  function mergeOptions(
    fake: ReturnType<typeof fakeServer>,
    noteId: string,
    onPublished = vi.fn(),
  ) {
    return {
      noteId,
      online: true,
      codec,
      onPublished,
      deps: {
        loadBody: async () => fake.body(),
        saveBody: async ({
          noteId: id,
          baseRev,
          content,
        }: {
          noteId: string;
          baseRev: number;
          content: unknown;
        }) => fake.server.saveNoteBody({ noteId: id, baseRev, content, operationId: "op" }),
        isConflict: () => true,
      },
    };
  }

  it("created offline then reconnected: waits for the create, then fast-forwards from revision 0", async () => {
    const { store, engine, wrapper } = await harness();
    const fake = fakeServer(null);
    const { result: actions } = renderHook(() => useNoteActions("w1", fake.server), { wrapper });
    let noteId = "";
    await waitFor(async () => {
      noteId = (await actions.current.createNote({ content: doc("spoken idea") })).noteId;
    });
    const onPublished = vi.fn();
    renderHook(() => useOfflineNoteMerge(mergeOptions(fake, noteId, onPublished)), { wrapper });

    // The create is still queued: nothing is saved yet and the draft is kept.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(fake.saves).toEqual([]);
    expect(await store.getOfflineNoteDraft(noteId)).not.toBeNull();

    // The create commits: the outbox drains, and the draft reaches the server over revision 0.
    await act(async () => {
      for (const item of await store.listOutbox()) await store.removeOutbox(item.operationId);
      await engine.syncOnce().catch(() => {});
    });
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(1));
    expect(fake.saves[0]).toMatchObject({ noteId, baseRev: 0, content: doc("spoken idea") });
    expect(await store.getOfflineNoteDraft(noteId)).toBeNull();
  });

  it("merges a non-overlapping server change on reconnect", async () => {
    const { store, wrapper } = await harness();
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: SCOPE,
      baseBodyRev: 1,
      baseContent: doc("a", "b", "c"),
      draftContent: doc("a", "b typed offline", "c"),
      updatedAt: 1,
    });
    const fake = fakeServer({ rev: 2, content: doc("a", "b", "c from device B") });
    const onPublished = vi.fn();
    renderHook(() => useOfflineNoteMerge(mergeOptions(fake, "n1", onPublished)), { wrapper });
    await waitFor(() => expect(onPublished).toHaveBeenCalledWith(3));
    expect(fake.body()?.content).toEqual(doc("a", "b typed offline", "c from device B"));
  });

  it("opens a conflict on overlapping edits, keeps both texts, and publishes only on request", async () => {
    const { store, wrapper } = await harness();
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: SCOPE,
      baseBodyRev: 1,
      baseContent: doc("a", "b"),
      draftContent: doc("a", "b typed offline"),
      updatedAt: 1,
    });
    const fake = fakeServer({ rev: 2, content: doc("a", "b from device B") });
    const { result } = renderHook(() => useOfflineNoteMerge(mergeOptions(fake, "n1")), { wrapper });
    await waitFor(() => expect(result.current.reviewing).toBe(true));
    expect(result.current.source).toBe("draft");
    expect(result.current.conflictCount).toBe(1);
    const hunk = result.current.hunks.find((h) => h.kind === "conflict");
    expect(hunk).toMatchObject({ mine: "b typed offline", theirs: "b from device B" });
    expect(fake.saves).toEqual([]);

    await act(async () => {
      if (hunk?.kind === "conflict")
        result.current.resolve(hunk.id, {
          source: "edited",
          text: "b typed offline\n\nb from device B",
        });
    });
    await act(async () => {
      await result.current.publish();
    });
    expect(fake.body()?.content).toEqual(doc("a", "b typed offline", "b from device B"));
    expect(await store.getOfflineNoteDraft("n1")).toBeNull();
  });
});

describe("note draft export", () => {
  it("serializes a draft as Markdown", () => {
    const file = noteDraftExport({
      noteId: "n1",
      scopeKey: SCOPE,
      baseBodyRev: 0,
      baseContent: "",
      draftContent: doc("first thought"),
      updatedAt: 1,
    });
    expect(file).toMatchObject({ filename: "n1.md", mime: "text/markdown" });
    expect(file.text).toContain("first thought");
  });

  it("lists a note draft of a lost scope as orphaned", async () => {
    const { store, wrapper } = await harness();
    await store.putOfflineNoteDraft({
      noteId: "n1",
      scopeKey: "user:gone",
      baseBodyRev: 0,
      baseContent: "",
      draftContent: doc("kept"),
      updatedAt: 1,
    });
    const { result } = renderHook(() => useOrphanedNoteDrafts(), { wrapper });
    await waitFor(() => expect(result.current?.map((d) => d.noteId)).toEqual(["n1"]));
  });
});
