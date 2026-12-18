import { mergeDocuments } from "@rumik/domain/docs";
import { editorSchema } from "@rumik/markdown";
import {
  closeHistory,
  history,
  redo as historyRedo,
  undo as historyUndo,
} from "@tiptap/pm/history";
import { Node } from "@tiptap/pm/model";
import { EditorState, Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Mapping } from "@tiptap/pm/transform";
import { collab } from "prosemirror-collab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { blockStart } from "./block-move";
import {
  createSoloBlockMovePlanner,
  soloMoveGate,
  type SoloMoveContext,
  type SoloMoveGate,
} from "./block-move-solo";
import {
  createClient,
  createServer,
  createSoloPort,
  docOf,
  serverApi,
  textsOf,
  type Json,
} from "./block-move-harness";
import { attachDocCollab } from "./doc-collab-session";

/**
 * Layer 5, solo only: the gate that keeps the move controls off, the planner they use, and the two
 * places a solo move can meet someone else: the solo -> live handover and the offline merge.
 * Collaborative moves stay off whatever happens here (`COLLABORATIVE_BLOCK_MOVE_PROVEN_SAFE`).
 */
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const nodeOf = (json: Json) => Node.fromJSON(editorSchema, json);
const stateOf = (json: Json, withHistory = false) =>
  EditorState.create({ doc: nodeOf(json), plugins: withHistory ? [history()] : [] });

const solo = (state: EditorState, patch: Partial<SoloMoveContext> = {}): SoloMoveContext => ({
  state,
  readOnly: false,
  online: true,
  collaboration: "solo",
  ...patch,
});

describe("soloMoveGate fails closed", () => {
  const state = stateOf(docOf("A", "B"));
  const refused = (gate: SoloMoveGate) => (gate.enabled ? "enabled" : gate.reason);

  it("is on for a writable, online, solo editor with no collab plugin", () => {
    expect(soloMoveGate(solo(state))).toEqual({ enabled: true });
  });

  it("is off when the context is unknown", () => {
    expect(refused(soloMoveGate(null))).toBe("unproven");
    expect(refused(soloMoveGate(undefined))).toBe("unproven");
  });

  it("is off for read-only, offline and live editing", () => {
    expect(refused(soloMoveGate(solo(state, { readOnly: true })))).toBe("read-only");
    expect(refused(soloMoveGate(solo(state, { online: false })))).toBe("offline");
    expect(refused(soloMoveGate(solo(state, { collaboration: "live" })))).toBe(
      "collaboration-unproven",
    );
  });

  it("is off when the editor carries a collab plugin, even if the host still says solo", () => {
    const attached = EditorState.create({
      doc: nodeOf(docOf("A", "B")),
      plugins: [collab({ version: 1 })],
    });
    expect(refused(soloMoveGate(solo(attached)))).toBe("collaboration-unproven");
  });

  it("still sees a collab plugin whose key was numbered by a second copy of the library", () => {
    // `prosemirror-state` names the second key of a name `collab$1`, as a duplicate bundle would.
    const second = new Plugin({ key: new PluginKey("collab") });
    expect((second as unknown as { key: string }).key).toMatch(/^collab\$\d+$/);
    const attached = EditorState.create({ doc: nodeOf(docOf("A", "B")), plugins: [second] });
    expect(refused(soloMoveGate(solo(attached)))).toBe("collaboration-unproven");
  });

  it("is not fooled by a plugin that only starts with the same letters", () => {
    const other = new Plugin({ key: new PluginKey("collabs") });
    const state = EditorState.create({ doc: nodeOf(docOf("A", "B")), plugins: [other] });
    expect(soloMoveGate(solo(state))).toEqual({ enabled: true });
  });

  it("reports a live and offline editor as a collaboration question", () => {
    expect(refused(soloMoveGate(solo(state, { collaboration: "live", online: false })))).toBe(
      "collaboration-unproven",
    );
  });

  it("is off when the supplier throws", () => {
    const planner = createSoloBlockMovePlanner(() => {
      throw new Error("no context");
    });
    expect(planner.availability()).toEqual({ enabled: false, reason: "unproven" });
    const ticket = { intent: planner.capture(nodeOf(docOf("A", "B")), 0, 1)!.intent };
    expect(planner.resolve(nodeOf(docOf("A", "B")), ticket)).toEqual({
      ok: false,
      reason: "unproven",
    });
  });
});

describe("the planner", () => {
  const apply = (state: EditorState, steps: readonly import("@tiptap/pm/transform").Step[]) => {
    const tr = state.tr;
    for (const step of steps) tr.step(step);
    return tr;
  };

  it("plans a move that keeps every block and edit", () => {
    const state = stateOf(docOf("A", "B", "C"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const ticket = planner.capture(state.doc, 0, 2)!;
    const plan = planner.resolve(state.doc, ticket);
    if (!plan.ok) throw new Error(plan.reason);
    expect(textsOf(apply(state, plan.steps).doc)).toEqual(["B", "C", "A"]);
    expect([plan.from, plan.to]).toEqual([0, 2]);
  });

  it("is not a move when source and destination are the same block or outside", () => {
    const state = stateOf(docOf("A", "B"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    expect(planner.capture(state.doc, 1, 1)).toBeNull();
    expect(planner.capture(state.doc, 0, 5)).toBeNull();
    expect(planner.capture(state.doc, -1, 1)).toBeNull();
  });

  it("follows the block by position when three paragraphs read the same", () => {
    const state = stateOf(docOf("same", "same", "same", "tail"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const ticket = planner.capture(state.doc, 1, 3)!;
    // The writer deletes the first identical paragraph while the gesture is open.
    const tr = state.tr.delete(0, state.doc.child(0).nodeSize);
    const plan = planner.resolve(tr.doc, ticket, tr.mapping);
    if (!plan.ok) throw new Error(plan.reason);
    expect([plan.from, plan.to]).toEqual([0, 2]);
    expect(textsOf(apply(EditorState.create({ doc: tr.doc }), plan.steps).doc)).toEqual([
      "same",
      "tail",
      "same",
    ]);
  });

  it("keeps following a block the writer edits while the gesture is open", () => {
    const state = stateOf(docOf("A", "B", "C"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const ticket = planner.capture(state.doc, 0, 2)!;
    const tr = state.tr.insertText(" typed", blockStart(state.doc, 0) + 2);
    const plan = planner.resolve(tr.doc, ticket, tr.mapping);
    if (!plan.ok) throw new Error(plan.reason);
    expect(textsOf(apply(EditorState.create({ doc: tr.doc }), plan.steps).doc)).toEqual([
      "B",
      "C",
      "A typed",
    ]);
  });

  it("cancels, and never brings a block back, when the source was deleted meanwhile", () => {
    const state = stateOf(docOf("A", "B", "C"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const ticket = planner.capture(state.doc, 0, 2)!;
    const tr = state.tr.delete(0, state.doc.child(0).nodeSize);
    expect(planner.resolve(tr.doc, ticket, tr.mapping)).toEqual({
      ok: false,
      reason: "source-gone",
    });
  });

  it("cancels when the destination was deleted meanwhile", () => {
    const state = stateOf(docOf("A", "B", "C"));
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const ticket = planner.capture(state.doc, 0, 2)!;
    const start = blockStart(state.doc, 2);
    const tr = state.tr.delete(start, start + state.doc.child(2).nodeSize);
    expect(planner.resolve(tr.doc, ticket, tr.mapping)).toEqual({
      ok: false,
      reason: "destination-gone",
    });
  });

  it("cancels a gesture captured before the editor went live, though the blocks are intact", () => {
    const state = stateOf(docOf("A", "B", "C"));
    let context = solo(state);
    const planner = createSoloBlockMovePlanner(() => context);
    const ticket = planner.capture(state.doc, 0, 2)!;
    context = solo(state, { collaboration: "live" });
    expect(planner.resolve(state.doc, ticket, new Mapping())).toEqual({
      ok: false,
      reason: "collaboration-unproven",
    });
  });

  it("cancels a gesture when the tab goes offline or the editor turns read-only", () => {
    const state = stateOf(docOf("A", "B", "C"));
    let context = solo(state);
    const planner = createSoloBlockMovePlanner(() => context);
    const ticket = planner.capture(state.doc, 0, 2)!;
    context = solo(state, { online: false });
    expect(planner.resolve(state.doc, ticket)).toEqual({ ok: false, reason: "offline" });
    context = solo(state, { readOnly: true });
    expect(planner.resolve(state.doc, ticket)).toEqual({ ok: false, reason: "read-only" });
  });

  it("cancels a gesture captured before the collab plugin was registered", () => {
    const state = stateOf(docOf("A", "B", "C"));
    let current = state;
    const planner = createSoloBlockMovePlanner(() => solo(current));
    const ticket = planner.capture(state.doc, 0, 2)!;
    current = state.reconfigure({ plugins: [collab({ version: 1 })] });
    expect(planner.resolve(current.doc, ticket)).toMatchObject({
      ok: false,
      reason: "collaboration-unproven",
    });
  });
});

describe("undo of a solo move", () => {
  function move(state: EditorState, from: number, to: number) {
    const planner = createSoloBlockMovePlanner(() => solo(state));
    const plan = planner.resolve(state.doc, planner.capture(state.doc, from, to)!);
    if (!plan.ok) throw new Error(plan.reason);
    const tr = state.tr;
    for (const step of plan.steps) tr.step(step);
    return state.apply(tr);
  }

  it("is one history step: undo restores the old order exactly, redo moves it again", () => {
    const start = stateOf(docOf("A", "B", "C"), true);
    const moved = move(start, 0, 2);
    expect(textsOf(moved.doc)).toEqual(["B", "C", "A"]);
    let current = moved;
    historyUndo(current, (tr: Transaction) => (current = current.apply(tr)));
    expect(current.doc.eq(start.doc)).toBe(true);
    historyRedo(current, (tr: Transaction) => (current = current.apply(tr)));
    expect(current.doc.eq(moved.doc)).toBe(true);
  });

  it("undoes typing made after the move first, then the move", () => {
    const start = stateOf(docOf("A", "B", "C"), true);
    let current = move(start, 0, 2);
    // The block controls close the history group after a move; typing then starts its own.
    current = current.apply(
      closeHistory(current.tr).insertText("!", blockStart(current.doc, 2) + 2),
    );
    expect(textsOf(current.doc)).toEqual(["B", "C", "A!"]);
    const undo = () => historyUndo(current, (tr: Transaction) => (current = current.apply(tr)));
    undo();
    expect(textsOf(current.doc)).toEqual(["B", "C", "A"]);
    undo();
    expect(current.doc.eq(start.doc)).toBe(true);
  });
});

describe("the solo -> live handover meets a solo move (AC10 races)", () => {
  const base = (): Json => docOf("A one", "B two", "C three", "D four");
  const MOVED_FROM = 0;
  const MOVED_TO = 3;
  const SHORT_TO = 2;

  /**
   * The editor starts solo at `base`. `during` runs while the attach is in flight (after `enterOt`,
   * before the snapshot is read), which is where a writer who just moved a block ends up.
   */
  async function race(options: {
    peer?: (peer: ReturnType<typeof createClient>) => Promise<void>;
    moveBefore?: boolean;
    moveDuring?: boolean;
    to?: number;
  }) {
    const server = createServer(base());
    const peer = createClient(server, "peer");
    if (options.peer) await options.peer(peer);
    peer.dispose();
    const port = createSoloPort({ local: base(), loaded: base() });
    const planner = createSoloBlockMovePlanner(() => solo(port.state()));
    const move = () => {
      const plan = planner.resolve(
        port.state().doc,
        planner.capture(port.state().doc, MOVED_FROM, options.to ?? MOVED_TO)!,
      );
      if (!plan.ok) throw new Error(plan.reason);
      const tr = port.state().tr;
      for (const step of plan.steps) tr.step(step);
      port.dispatch(tr);
    };
    if (options.moveBefore === true) move();

    const api = serverApi(server);
    const snapshot = api.getSnapshot.bind(api);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    api.getSnapshot = async (epoch) => {
      await held;
      return snapshot(epoch);
    };
    const diverged = vi.fn();
    const attaching = attachDocCollab({
      api,
      port: port.port,
      onDiverged: diverged,
      onFailure: (error) => {
        throw error as Error;
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    if (options.moveDuring === true) move();
    release();
    const session = await attaching;
    const flushed = await session.flush();
    return { server, port, planner, diverged, session, flushed, move };
  }

  it("a move made while the attach is in flight is merged with an edit elsewhere", async () => {
    // A moves down past B and C; the peer edits D, which the move does not cross.
    const result = await race({
      moveDuring: true,
      to: SHORT_TO,
      peer: async (peer) => {
        peer.append(3, " (peer)");
        await peer.send();
      },
    });
    expect(result.diverged).not.toHaveBeenCalled();
    expect(result.flushed).toBe("saved");
    expect(textsOf(result.server.persisted())).toEqual([
      "B two",
      "C three",
      "A one",
      "D four (peer)",
    ]);
    expect(textsOf(result.port.state().doc)).toEqual(textsOf(result.server.persisted()));
    result.session.detach();
  });

  it("a move that crosses a block the peer edited becomes a draft, not a guess", async () => {
    const result = await race({
      moveDuring: true,
      peer: async (peer) => {
        peer.append(1, " (peer)");
        await peer.send();
      },
    });
    expect(result.diverged).toHaveBeenCalledTimes(1);
    expect(textsOf(result.server.persisted())).toEqual([
      "A one",
      "B two (peer)",
      "C three",
      "D four",
    ]);
    result.session.detach();
  });

  it("a move made before the attach and an edit inside the moved block never both vanish", async () => {
    const result = await race({
      moveBefore: true,
      peer: async (peer) => {
        peer.append(0, " (peer)");
        await peer.send();
      },
    });
    // The merge cannot place a reorder next to an edit of the same block: the move is kept as a
    // draft (not lost, not applied silently) and the live document carries the peer's edit.
    expect(result.diverged).toHaveBeenCalledTimes(1);
    const draft = nodeOf(result.diverged.mock.calls[0]![0].content);
    expect(textsOf(draft)).toEqual(["B two", "C three", "D four", "A one"]);
    expect(textsOf(result.server.persisted())).toEqual([
      "A one (peer)",
      "B two",
      "C three",
      "D four",
    ]);
    result.session.detach();
  });

  it("a move over a block the peer deleted stays a draft and the delete stays deleted", async () => {
    const result = await race({
      moveBefore: true,
      peer: async (peer) => {
        peer.remove(2);
        await peer.send();
      },
    });
    expect(result.diverged).toHaveBeenCalledTimes(1);
    expect(textsOf(result.server.persisted())).toEqual(["A one", "B two", "D four"]);
    expect(textsOf(result.port.state().doc)).toEqual(["A one", "B two", "D four"]);
    result.session.detach();
  });

  it("refuses every move once the editor is attached, and changes nothing", async () => {
    const result = await race({});
    const before = result.port.state().doc;
    const ticket = result.planner.capture(before, 0, 2)!;
    expect(result.planner.availability()).toEqual({
      enabled: false,
      reason: "collaboration-unproven",
    });
    expect(result.planner.resolve(before, ticket)).toEqual({
      ok: false,
      reason: "collaboration-unproven",
    });
    expect(() => result.move()).toThrow("collaboration-unproven");
    expect(result.port.state().doc.eq(before)).toBe(true);
    result.session.detach();
  });

  it("allows moves again after the session detached and the editor went back to solo", async () => {
    const result = await race({});
    result.session.detach();
    expect(result.planner.availability()).toEqual({ enabled: true });
  });
});

describe("offline reconciliation of a solo move", () => {
  const base = docOf("A one", "B two", "C three", "D four");
  const moved = docOf("B two", "C three", "D four", "A one");
  const rebuilt = (doc: unknown) => textsOf(nodeOf(doc as Json));

  it("gates the move off while the tab is offline", () => {
    const state = stateOf(base);
    expect(soloMoveGate(solo(state, { online: false }))).toEqual({
      enabled: false,
      reason: "offline",
    });
  });

  it("merges cleanly only when the other side stayed out of the range the move crosses", () => {
    const movedShort = docOf("B two", "C three", "A one", "D four");
    const editedBeyond = docOf("A one", "B two", "C three", "D four (peer)");
    const clean = mergeDocuments(base, movedShort, editedBeyond);
    if (clean.status !== "clean") throw new Error("expected a clean merge");
    expect(rebuilt(clean.content)).toEqual(["B two", "C three", "A one", "D four (peer)"]);
    // An edit at the end of the crossed range is a conflict: the member decides, nothing is guessed.
    expect(mergeDocuments(base, moved, editedBeyond).status).toBe("conflict");
  });

  it("treats a swap of neighbours as ambiguous as soon as the other side changed anything", () => {
    const swapped = docOf("B two", "A one", "C three", "D four");
    expect(mergeDocuments(base, swapped, docOf("A one", "B two", "C three", "D4")).status).toBe(
      "conflict",
    );
  });

  it.each([
    ["an edit in the moved block", docOf("A one (peer)", "B two", "C three", "D four")],
    ["an edit in a crossed block", docOf("A one", "B two (peer)", "C three", "D four")],
    ["a crossed block deleted", docOf("A one", "C three", "D four")],
    ["the moved block deleted", docOf("B two", "C three", "D four")],
    ["a block inserted in the range", docOf("A one", "B two", "NEW", "C three", "D four")],
  ])("never merges silently over %s", (_name, theirs) => {
    // Every one of these crosses the moved range, so the merge must refuse and let the writer see it.
    expect(mergeDocuments(base, moved, theirs).status).toBe("conflict");
  });

  it("takes the server's version without a conflict when the move reached it first", () => {
    expect(mergeDocuments(base, moved, moved)).toMatchObject({ status: "clean" });
  });

  it("is ambiguous, not guessed, when identical paragraphs sit in the moved range", () => {
    const sameBase = docOf("x", "same", "same", "y");
    const sameMoved = docOf("same", "same", "y", "x");
    const theirs = docOf("x", "same", "same (peer)", "y");
    expect(mergeDocuments(sameBase, sameMoved, theirs).status).toBe("conflict");
  });
});
