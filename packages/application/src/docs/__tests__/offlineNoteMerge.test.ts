import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { OfflineNoteDraft } from "@rumik/domain/repositories";
import { resolveMerge } from "@rumik/domain/docs";
import {
  publishResolvedNoteMerge,
  reconcileOfflineNoteDraft,
  type OfflineNoteMergeDeps,
} from "../offline-note-merge";
import type { RemoteBody } from "../offline-merge";

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(p) });

class Conflict extends Error {}

/** A server with one note body; `saveBody` is conditional on the revision, like `saveNoteBody`. */
function setup(initial: RemoteBody, draft?: Partial<OfflineNoteDraft>) {
  const store = new MemoryLocalStore();
  let remote = initial;
  const saves: { noteId: string; baseRev: number; content: unknown }[] = [];
  const deps: OfflineNoteMergeDeps = {
    store,
    loadBody: async () => remote,
    saveBody: async ({ noteId, baseRev, content }) => {
      if (baseRev !== (remote?.rev ?? 0)) throw new Conflict("The note changed");
      saves.push({ noteId, baseRev, content });
      remote = { rev: baseRev + 1, content };
      return { rev: remote.rev };
    },
    isConflict: (error) => error instanceof Conflict,
  };
  const ready = store.putOfflineNoteDraft({
    noteId: "n1",
    scopeKey: "user:me",
    baseBodyRev: 1,
    baseContent: doc("a", "b", "c"),
    draftContent: doc("a", "b spoken offline", "c"),
    updatedAt: 10,
    ...draft,
  });
  return {
    store,
    deps,
    saves,
    ready,
    remote: () => remote,
    setRemote: (next: RemoteBody) => (remote = next),
  };
}

describe("reconcileOfflineNoteDraft", () => {
  it("fast-forwards when the server head is still the draft's base, then drops the draft", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;

    const outcome = await reconcileOfflineNoteDraft(t.deps, "n1");

    expect(outcome).toEqual({ status: "published", mode: "fast-forward", rev: 2 });
    expect(t.saves).toEqual([
      { noteId: "n1", baseRev: 1, content: doc("a", "b spoken offline", "c") },
    ]);
    expect(await t.store.getOfflineNoteDraft("n1")).toBeNull();
  });

  it("publishes a newer draft written while the older one was being published", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const newer = doc("a", "b spoken offline", "c", "typed during the save");
    const save = t.deps.saveBody;
    t.deps.saveBody = async (input) => {
      const saved = await save(input);
      // The member kept typing while the network save was in flight.
      await t.store.putOfflineNoteDraft({
        noteId: "n1",
        scopeKey: "user:me",
        baseBodyRev: 1,
        baseContent: doc("a", "b", "c"),
        draftContent: newer,
        updatedAt: 20,
      });
      return saved;
    };

    expect(await reconcileOfflineNoteDraft(t.deps, "n1")).toMatchObject({
      status: "published",
      rev: 3,
    });

    expect(t.remote()?.content).toEqual(newer);
    expect(await t.store.getOfflineNoteDraft("n1")).toBeNull();
  });

  it("saves a note created offline over revision 0", async () => {
    const t = setup(null, {
      baseBodyRev: 0,
      baseContent: { type: "doc", content: [{ type: "paragraph" }] },
      draftContent: doc("first thought"),
    });
    await t.ready;

    const outcome = await reconcileOfflineNoteDraft(t.deps, "n1");

    expect(outcome).toEqual({ status: "published", mode: "fast-forward", rev: 1 });
    expect(t.remote()?.content).toEqual(doc("first thought"));
  });

  it("merges a non-overlapping server change cleanly and saves it over the new head", async () => {
    const t = setup({ rev: 2, content: doc("a", "b", "c from another device") });
    await t.ready;

    const outcome = await reconcileOfflineNoteDraft(t.deps, "n1");

    expect(outcome).toEqual({ status: "published", mode: "merged", rev: 3 });
    expect(t.remote()?.content).toEqual(doc("a", "b spoken offline", "c from another device"));
    expect(await t.store.getOfflineNoteDraft("n1")).toBeNull();
  });

  it("returns a conflict that keeps both texts on overlapping edits, and saves nothing", async () => {
    const t = setup({ rev: 2, content: doc("a", "b from the other device", "c") });
    await t.ready;

    const outcome = await reconcileOfflineNoteDraft(t.deps, "n1");

    if (outcome.status !== "conflict")
      throw new Error(`expected a conflict, got ${outcome.status}`);
    expect(t.saves).toEqual([]);
    expect(outcome.conflict.docId).toBe("n1");
    expect(outcome.conflict.theirsRev).toBe(2);
    expect(outcome.conflict.mine).toEqual(doc("a", "b spoken offline", "c"));
    expect(outcome.conflict.theirs).toEqual(doc("a", "b from the other device", "c"));
    expect(outcome.conflict.result.conflictCount).toBe(1);
    // Nothing is deleted until a resolution is published.
    expect(await t.store.getOfflineNoteDraft("n1")).not.toBeNull();
  });

  it("publishes a resolved conflict over the revision it was merged against", async () => {
    const t = setup({ rev: 2, content: doc("a", "b from the other device", "c") });
    await t.ready;
    const outcome = await reconcileOfflineNoteDraft(t.deps, "n1");
    if (outcome.status !== "conflict") throw new Error("expected a conflict");
    const hunk = outcome.conflict.result.hunks.find((h) => h.kind === "conflict");
    if (hunk?.kind !== "conflict") throw new Error("expected a conflict hunk");
    expect(resolveMerge(outcome.conflict.result, {}).status).toBe("unresolved");

    const published = await publishResolvedNoteMerge(t.deps, outcome.conflict, {
      [hunk.id]: [...hunk.mine, ...hunk.theirs],
    });

    expect(published).toEqual({ status: "published", rev: 3 });
    expect(t.remote()?.content).toEqual(
      doc("a", "b spoken offline", "b from the other device", "c"),
    );
    expect(await t.store.getOfflineNoteDraft("n1")).toBeNull();
  });

  it("waits while the note's createNote is still queued, and keeps the draft", async () => {
    const t = setup(null, { baseBodyRev: 1, baseContent: doc(""), draftContent: doc("idea") });
    await t.ready;
    await t.store.enqueue({
      operationId: "op-1",
      fn: "notes:createNote",
      args: { noteId: "n1", operationId: "op-1", title: "", mode: "quick" },
      scopeKey: "user:me",
      createdAt: 1,
      attempts: 0,
    });

    expect(await reconcileOfflineNoteDraft(t.deps, "n1")).toEqual({ status: "waiting" });
    expect(t.saves).toEqual([]);
    expect(await t.store.getOfflineNoteDraft("n1")).not.toBeNull();

    // Once the create committed, the same draft is saved.
    await t.store.removeOutbox("op-1");
    t.setRemote({ rev: 1, content: doc("") });
    expect(await reconcileOfflineNoteDraft(t.deps, "n1")).toMatchObject({ status: "published" });
  });

  it("answers none for a note without a draft", async () => {
    const t = setup(null);
    await t.store.deleteOfflineNoteDraft("n1");
    expect(await reconcileOfflineNoteDraft(t.deps, "n1")).toEqual({ status: "none" });
  });
});
