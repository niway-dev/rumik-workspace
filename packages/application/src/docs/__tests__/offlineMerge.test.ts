import { describe, expect, it } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { OfflineDocDraft } from "@rumik/domain/repositories";
import {
  openProposal,
  publishDraftProposal,
  publishResolvedMerge,
  reconcileOfflineDraft,
  type OfflineMergeDeps,
  type RemoteBody,
} from "../offline-merge";

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(p) });

class Conflict extends Error {}

/** A server with one body per doc; `saveBody` is conditional on the revision, like the real one. */
function setup(initial: RemoteBody, draft?: Partial<OfflineDocDraft>) {
  const store = new MemoryLocalStore();
  let remote = initial;
  const saves: { baseRev: number; content: unknown }[] = [];
  let beforeLoad: (() => void) | null = null;
  const deps: OfflineMergeDeps = {
    store,
    loadBody: async () => {
      beforeLoad?.();
      return remote;
    },
    saveBody: async ({ baseRev, content }) => {
      if (baseRev !== (remote?.rev ?? 0)) throw new Conflict("The description changed");
      saves.push({ baseRev, content });
      remote = { rev: baseRev + 1, content };
      return { rev: remote.rev };
    },
    isConflict: (error) => error instanceof Conflict,
  };
  const ready = store.putOfflineDraft({
    docId: "d1",
    scopeKey: "ws",
    baseBodyRev: 1,
    baseContent: doc("a", "b", "c"),
    draftContent: doc("a", "B edited offline", "c"),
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
    beforeLoad: (fn: () => void) => (beforeLoad = fn),
  };
}

describe("reconcileOfflineDraft", () => {
  it("hands the server the text it merged against, and does not retry an overlap", async () => {
    const t = setup({ rev: 2, content: doc("a", "b", "c edited by a teammate") });
    await t.ready;
    const inputs: unknown[] = [];
    const overlap = Object.assign(new Error("overlap"), { overlap: true });
    t.deps.saveBody = async (input) => {
      inputs.push(input);
      throw overlap;
    };
    t.deps.isConflict = (error) => error instanceof Error && !("overlap" in error);
    await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toBe(overlap);
    // One attempt: an overlap with live editors is not a lost race.
    expect(inputs).toHaveLength(1);
    expect(inputs[0]).toMatchObject({
      baseRev: 2,
      baseContent: doc("a", "b", "c edited by a teammate"),
    });
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("keeps the offline text when a publish-mode doc refuses the save", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const refusal = new Conflict("This document only changes when a person publishes");
    t.deps.saveBody = async () => {
      throw refusal;
    };
    t.deps.isConflict = () => false;
    await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toBe(refusal);
    expect((await t.store.getOfflineDraft("d1"))?.draftContent).toEqual(
      doc("a", "B edited offline", "c"),
    );
  });

  it("returns none when the doc has no draft", async () => {
    const { deps } = setup({ rev: 1, content: doc("a") });
    expect(await reconcileOfflineDraft(deps, "other")).toEqual({ status: "none" });
  });

  it("saves the draft as it is when nobody saved since the base (fast path)", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const result = await reconcileOfflineDraft(t.deps, "d1");
    expect(result).toEqual({ status: "published", mode: "fast-forward", rev: 2 });
    expect(t.saves).toEqual([{ baseRev: 1, content: doc("a", "B edited offline", "c") }]);
    expect(await t.store.getOfflineDraft("d1")).toBeNull();
  });

  it("merges a teammate's edit of another block and saves over the head revision", async () => {
    const t = setup({ rev: 4, content: doc("a", "b", "C edited by a teammate") });
    await t.ready;
    const result = await reconcileOfflineDraft(t.deps, "d1");
    expect(result).toEqual({ status: "published", mode: "merged", rev: 5 });
    expect(t.saves[0]).toEqual({
      baseRev: 4,
      content: doc("a", "B edited offline", "C edited by a teammate"),
    });
    expect(await t.store.getOfflineDraft("d1")).toBeNull();
  });

  it("does not save when both edited the same block: it returns the conflict and keeps the draft", async () => {
    const t = setup({ rev: 3, content: doc("a", "B edited by a teammate", "c") });
    await t.ready;
    const result = await reconcileOfflineDraft(t.deps, "d1");
    expect(result.status).toBe("conflict");
    if (result.status !== "conflict") return;
    expect(result.conflict.theirsRev).toBe(3);
    expect(result.conflict.result.conflictCount).toBe(1);
    expect(result.conflict.docId).toBe("d1");
    expect(t.saves).toEqual([]);
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("drops a draft that is back to its base text", async () => {
    const t = setup({ rev: 5, content: doc("x") }, { draftContent: doc("a", "b", "c") });
    await t.ready;
    expect(await reconcileOfflineDraft(t.deps, "d1")).toEqual({ status: "none" });
    expect(t.saves).toEqual([]);
    expect(await t.store.getOfflineDraft("d1")).toBeNull();
  });

  it("starts again when a teammate saves between the load and the save", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    let first = true;
    t.beforeLoad(() => {
      // The first load sees rev 1; right after it a teammate saves.
      if (!first) return;
      first = false;
      queueMicrotask(() => t.setRemote({ rev: 2, content: doc("a", "b", "c", "d by a teammate") }));
    });
    const result = await reconcileOfflineDraft(t.deps, "d1");
    expect(result).toEqual({ status: "published", mode: "merged", rev: 3 });
    expect(t.remote()?.content).toEqual(doc("a", "B edited offline", "c", "d by a teammate"));
  });

  it("gives up with an error after repeated lost races and keeps the draft", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    t.deps.saveBody = async () => {
      throw new Conflict("The description changed");
    };
    await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow(/keeps changing/);
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("propagates a network failure and keeps the draft", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    t.deps.loadBody = async () => {
      throw new Error("OFFLINE");
    };
    await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow("OFFLINE");
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  describe("a draft that overlaps a live editing session the stored body has not caught up with", () => {
    /** The stored body still holds the base (rev 1) while a session holds a teammate's edit. */
    async function overlapping() {
      const t = setup({ rev: 1, content: doc("a", "b", "c") });
      await t.ready;
      class Overlap extends Error {}
      t.deps.saveBody = async () => {
        throw new Overlap("The changes overlap");
      };
      t.deps.isConflict = () => false;
      t.deps.isOverlap = (error) => error instanceof Overlap;
      return t;
    }

    it("opens the conflict against the live document instead of failing", async () => {
      const t = await overlapping();
      t.deps.loadLiveBody = async () => ({ content: doc("a", "B edited by a teammate", "c") });
      const result = await reconcileOfflineDraft(t.deps, "d1");
      expect(result.status).toBe("conflict");
      if (result.status !== "conflict") return;
      expect(result.conflict.theirsRev).toBe(1);
      expect(result.conflict.theirs).toEqual(doc("a", "B edited by a teammate", "c"));
      expect(result.conflict.result.conflictCount).toBe(1);
      expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
    });

    it("rethrows the overlap when there is no live document to show", async () => {
      const t = await overlapping();
      t.deps.loadLiveBody = async () => null;
      await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow("The changes overlap");
      expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
    });

    it("rethrows the overlap when the live document does not confirm a conflict", async () => {
      const t = await overlapping();
      t.deps.loadLiveBody = async () => ({ content: doc("a", "b", "c edited by a teammate") });
      await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow("The changes overlap");
    });

    it("keeps rethrowing an overlap when the host cannot read the live document", async () => {
      const t = await overlapping();
      await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow("The changes overlap");
    });
  });

  it("treats a doc with no body yet as an empty one", async () => {
    const t = setup(null, { baseBodyRev: 0, baseContent: doc(""), draftContent: doc("first") });
    await t.ready;
    const result = await reconcileOfflineDraft(t.deps, "d1");
    expect(result).toEqual({ status: "published", mode: "fast-forward", rev: 1 });
  });
});

describe("publishing needs a person", () => {
  const recording = (t: ReturnType<typeof setup>) => {
    const flags: (boolean | undefined)[] = [];
    const save = t.deps.saveBody;
    t.deps.saveBody = async (input) => {
      flags.push(input.publish);
      return save(input);
    };
    return flags;
  };

  it("a reconnect never says publish", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const flags = recording(t);
    await reconcileOfflineDraft(t.deps, "d1");
    expect(flags).toEqual([undefined]);
  });

  it("publishing an offline draft by hand says publish", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const flags = recording(t);
    await reconcileOfflineDraft(t.deps, "d1", { publish: true });
    expect(flags).toEqual([true]);
  });

  it("publishing a draft or a resolved merge says publish", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const flags = recording(t);
    const proposal = {
      docId: "d1",
      scopeKey: "ws",
      baseRev: 1,
      baseContent: doc("a", "b", "c"),
      content: doc("a", "b", "c", "d"),
    };
    await publishDraftProposal(t.deps, proposal);
    const conflict = await openProposal(t.deps, { ...proposal, content: doc("a", "b", "c", "e") });
    await publishResolvedMerge(t.deps, conflict, { 0: [] }, { keepOfflineDraft: true });
    expect(flags).toEqual([true, true]);
  });

  it("holds the draft when the doc only changes by publishing", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const refusal = new Error("publish mode");
    t.deps.saveBody = async () => {
      throw refusal;
    };
    t.deps.isHeld = (error) => error === refusal;
    expect(await reconcileOfflineDraft(t.deps, "d1")).toEqual({ status: "held" });
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });
});

describe("text typed while a publish waits for the network", () => {
  const newer = doc("a", "B edited offline and typed further", "c");

  it.each([
    ["the head did not move", { rev: 1, content: doc("a", "b", "c") }, newer],
    [
      "a teammate edited another block",
      { rev: 2, content: doc("a", "b", "c by a teammate") },
      doc("a", "B edited offline and typed further", "c by a teammate"),
    ],
  ])("is published by the same reconcile when %s", async (_name, head, expected) => {
    const t = setup(head);
    await t.ready;
    const save = t.deps.saveBody;
    t.deps.saveBody = async (input) => {
      if (t.saves.length === 0) {
        const current = (await t.store.getOfflineDraft("d1"))!;
        await t.store.putOfflineDraft({ ...current, draftContent: newer, updatedAt: 11 });
      }
      return save(input);
    };
    expect(await reconcileOfflineDraft(t.deps, "d1")).toMatchObject({
      status: "published",
      rev: head.rev + 2,
    });
    expect(t.saves).toHaveLength(2);
    expect(t.remote()?.content).toEqual(expected);
    expect(await t.store.getOfflineDraft("d1")).toBeNull();
  });

  it("stays as the draft when the second save cannot reach the server", async () => {
    const t = setup({ rev: 1, content: doc("a", "b", "c") });
    await t.ready;
    const save = t.deps.saveBody;
    t.deps.saveBody = async (input) => {
      if (t.saves.length > 0) throw new Error("offline");
      const current = (await t.store.getOfflineDraft("d1"))!;
      await t.store.putOfflineDraft({ ...current, draftContent: newer, updatedAt: 11 });
      return save(input);
    };
    await expect(reconcileOfflineDraft(t.deps, "d1")).rejects.toThrow("offline");
    expect((await t.store.getOfflineDraft("d1"))?.draftContent).toEqual(newer);
    // The next reconnect merges against the text that did reach the server, not against itself.
    t.deps.saveBody = save;
    expect(await reconcileOfflineDraft(t.deps, "d1")).toMatchObject({ status: "published" });
    expect(t.remote()?.content).toEqual(newer);
  });

  it("does not collide with the member's own resolution after a resolved merge", async () => {
    const t = setup({ rev: 2, content: doc("a", "B by a teammate", "c") });
    await t.ready;
    const outcome = await reconcileOfflineDraft(t.deps, "d1");
    if (outcome.status !== "conflict") throw new Error("expected a conflict");
    const current = (await t.store.getOfflineDraft("d1"))!;
    const extended = doc("a", "B edited offline and then some", "c");
    await t.store.putOfflineDraft({ ...current, draftContent: extended, updatedAt: 11 });
    await publishResolvedMerge(t.deps, outcome.conflict, { 0: [p("B edited offline")] });
    expect(await reconcileOfflineDraft(t.deps, "d1")).toMatchObject({ status: "published" });
    expect(t.remote()?.content).toEqual(extended);
  });

  it("is kept by a resolved merge", async () => {
    const t = setup({ rev: 2, content: doc("a", "B by a teammate", "c") });
    await t.ready;
    const outcome = await reconcileOfflineDraft(t.deps, "d1");
    if (outcome.status !== "conflict") throw new Error("expected a conflict");
    const current = (await t.store.getOfflineDraft("d1"))!;
    await t.store.putOfflineDraft({ ...current, draftContent: newer, updatedAt: 11 });
    expect(await publishResolvedMerge(t.deps, outcome.conflict, { 0: [p("mine")] })).toEqual({
      status: "published",
      rev: 3,
      newerDraft: true,
    });
    expect((await t.store.getOfflineDraft("d1"))?.draftContent).toEqual(newer);
  });
});

describe("publishResolvedMerge", () => {
  async function conflicted() {
    const t = setup({ rev: 3, content: doc("a", "B by a teammate", "c") });
    await t.ready;
    const result = await reconcileOfflineDraft(t.deps, "d1");
    if (result.status !== "conflict") throw new Error("expected a conflict");
    return { t, conflict: result.conflict };
  }

  it("saves the member's resolution over the head revision and removes the draft", async () => {
    const { t, conflict } = await conflicted();
    const published = await publishResolvedMerge(t.deps, conflict, {
      0: [p("B merged by hand")],
    });
    expect(published).toEqual({ status: "published", rev: 4 });
    expect(t.saves[0]).toEqual({ baseRev: 3, content: doc("a", "B merged by hand", "c") });
    expect(await t.store.getOfflineDraft("d1")).toBeNull();
  });

  it("refuses to publish while a conflict has no resolution", async () => {
    const { t, conflict } = await conflicted();
    await expect(publishResolvedMerge(t.deps, conflict, {})).rejects.toThrow(
      /without a resolution/,
    );
    expect(t.saves).toEqual([]);
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("reports a stale resolution when a teammate saved meanwhile", async () => {
    const { t, conflict } = await conflicted();
    t.setRemote({ rev: 4, content: doc("a", "B by a teammate again", "c") });
    const published = await publishResolvedMerge(t.deps, conflict, { 0: [p("mine")] });
    expect(published).toEqual({ status: "stale" });
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });
});

describe("openProposal", () => {
  const base = doc("a", "b", "c");
  const proposal = {
    docId: "d1",
    scopeKey: "ws",
    baseContent: base,
    content: doc("a", "B proposed", "c"),
  };

  it("opens a clean proposal as a conflict-free review and saves nothing", async () => {
    const t = setup({ rev: 2, content: doc("a", "b", "c extended") });
    const conflict = await openProposal(t.deps, proposal);
    expect(conflict.result.conflictCount).toBe(0);
    expect(conflict.theirsRev).toBe(2);
    expect(t.saves).toEqual([]);
    const outcome = await publishResolvedMerge(t.deps, conflict, {}, { keepOfflineDraft: true });
    expect(outcome).toEqual({ status: "published", rev: 3 });
    expect(JSON.stringify(t.remote()?.content)).toContain("B proposed");
    expect(JSON.stringify(t.remote()?.content)).toContain("c extended");
  });

  it("leaves the member's own offline draft alone when a proposal is published", async () => {
    const t = setup({ rev: 1, content: base });
    await t.ready;
    const conflict = await openProposal(t.deps, proposal);
    await publishResolvedMerge(t.deps, conflict, {}, { keepOfflineDraft: true });
    expect(await t.store.getOfflineDraft("d1")).not.toBeNull();
  });

  it("opens an overlapping proposal with the conflict to resolve", async () => {
    const t = setup({ rev: 2, content: doc("a", "b by a teammate", "c") });
    const conflict = await openProposal(t.deps, proposal);
    expect(conflict.result.conflictCount).toBe(1);
    expect(conflict.theirs).toEqual(doc("a", "b by a teammate", "c"));
    expect(t.saves).toEqual([]);
  });

  it("treats a doc with no body yet as empty", async () => {
    const t = setup(null);
    const conflict = await openProposal(t.deps, proposal);
    expect(conflict.theirsRev).toBe(0);
  });
});
