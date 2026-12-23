import { docDiffTransform, editorSchema } from "@rumik/markdown/schema";
import { EditorState, type Plugin, type Transaction } from "@tiptap/pm/state";
import { Node } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { getVersion, sendableSteps } from "prosemirror-collab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocCollabApi } from "./doc-collab-api";
import {
  attachDocCollab,
  DOCS_OT_REMOTE_PULL_MS,
  DOCS_OT_WATCH_RETRY_MS,
  type CollabEditorPort,
} from "./doc-collab-session";
import { createOtSyncController } from "./ot-sync-controller";

// The real controller, with the factory watched so a test can reach the one a session made.
vi.mock("./ot-sync-controller", { spy: true });

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

const inactive = () => ({ data: { code: "CONFLICT", reason: "OT_INACTIVE" } });

/** A promise the test opens: a server answer that has not arrived yet. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

type Watcher = {
  onValue: (version: number | null) => void;
  onError: (error: unknown) => void;
};

/** A component server with Convex's semantics: a stale `submitSteps` answers `needs-rebase`. */
function fakeServer(initial: unknown, options: { staleSnapshot?: boolean } = {}) {
  let current = Node.fromJSON(editorSchema, initial);
  let seedJson = JSON.stringify(initial);
  const log: { step: string; clientId: string | number }[] = [];
  let epoch = 1;
  const watchers = new Set<Watcher>();
  const calls = { enterOt: 0, submit: 0, watch: 0 };
  /** Answers the test holds back, and a failure the next submits answer with. */
  const hold: {
    enter?: Promise<void>;
    submitted?: Promise<void>;
    refusal?: unknown;
    /** `enterOt` answers with this: the caller may no longer use the doc. */
    denied?: unknown;
    /** Run after a snapshot is read, and on every new version subscription. */
    afterSnapshot?: () => void;
    subscribed?: (watcher: Watcher) => void;
  } = {};
  const assertLive = (otEpoch: number) => {
    if (otEpoch !== epoch) throw inactive();
  };
  const append = (raw: string, clientId: string | number) => {
    const result = Step.fromJSON(editorSchema, JSON.parse(raw)).apply(current);
    if (result.doc === null) throw new Error("bad step");
    current = result.doc;
    log.push({ step: raw, clientId });
  };
  const api: DocCollabApi = {
    enterOt: async () => {
      calls.enterOt += 1;
      await hold.enter;
      if (hold.denied !== undefined) throw hold.denied;
      return { otEpoch: epoch, baseBodyRev: 1 };
    },
    // A stale snapshot is the normal case between two compactions: version 1 plus a log.
    getSnapshot: async () => {
      const snapshot =
        options.staleSnapshot === true
          ? { content: seedJson, version: 1 }
          : { content: JSON.stringify(current.toJSON()), version: log.length + 1 };
      hold.afterSnapshot?.();
      return snapshot;
    },
    getSteps: async (otEpoch, version) => {
      assertLive(otEpoch);
      const slice = log.slice(version - 1);
      return {
        steps: slice.map((entry) => entry.step),
        clientIds: slice.map((entry) => entry.clientId),
        version: log.length + 1,
      };
    },
    submitSteps: async (otEpoch, args) => {
      calls.submit += 1;
      assertLive(otEpoch);
      if (hold.refusal !== undefined) {
        const { refusal } = hold;
        await hold.submitted;
        throw refusal;
      }
      if (args.version !== log.length + 1) {
        const missed = log.slice(args.version - 1);
        return {
          status: "needs-rebase",
          steps: missed.map((entry) => entry.step),
          clientIds: missed.map((entry) => entry.clientId),
        };
      }
      for (const raw of args.steps) append(raw, args.clientId);
      // Applied at once; the answer may arrive later.
      await hold.submitted;
      return { status: "synced" };
    },
    submitSnapshot: async () => null,
    mergeIncoming: async () => ({ content: null }),
    heartbeat: async () => ({ sessionToken: "t" }),
    leave: async () => null,
    watchLatestVersion: (_epoch, onValue, onError) => {
      calls.watch += 1;
      const watcher = { onValue, onError };
      watchers.add(watcher);
      hold.subscribed?.(watcher);
      return () => watchers.delete(watcher);
    },
    watchPresence: () => () => {},
  };
  return {
    api,
    calls,
    hold,
    doc: () => current.toJSON() as unknown,
    /** Another client's write, straight into the log. */
    edit(change: (tr: Transform) => void) {
      const transform = new Transform(current);
      change(transform);
      for (const step of transform.steps) append(JSON.stringify(step.toJSON()), "other");
    },
    /** The `latestVersion` subscription answers. */
    publish(version = log.length + 1) {
      for (const watcher of watchers) watcher.onValue(version);
    },
    /** The `latestVersion` query fails. */
    fail(error: unknown) {
      for (const watcher of watchers) watcher.onError(error);
    },
    /** The session is closed and a new one opened from the same text: a new epoch. */
    reopen() {
      epoch += 1;
      seedJson = JSON.stringify(current.toJSON());
      log.length = 0;
    },
  };
}

function fakePort(local: unknown, loaded: { rev: number; content: unknown } | null) {
  let state = EditorState.create({ doc: Node.fromJSON(editorSchema, local) });
  const listeners = new Set<() => void>();
  const initial = JSON.stringify(loaded?.content ?? local);
  const port: CollabEditorPort = {
    getState: () => state,
    dispatch(tr: Transaction) {
      state = state.apply(tr);
      if (tr.docChanged) for (const listener of listeners) listener();
    },
    registerPlugin(plugin: Plugin) {
      state = state.reconfigure({ plugins: [...state.plugins, plugin] });
    },
    unregisterPlugin: (key) => {
      state = state.reconfigure({
        plugins: state.plugins.filter((plugin) => plugin.spec.key !== key),
      });
    },
    onUpdate(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getLoaded: () => loaded,
    isDirty: () => JSON.stringify(state.doc.toJSON()) !== initial,
    notifyChanged: () => {},
  };
  return { port, doc: () => state.doc.toJSON() as unknown };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("attachDocCollab", () => {
  it("adopts the snapshot and sends later typing", async () => {
    const server = fakeServer(doc("one", "two"));
    const editor = fakePort(doc("one"), { rev: 1, content: doc("one") });
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {
        throw new Error("no divergence expected");
      },
      onFailure: (error) => {
        throw error as Error;
      },
    });
    // The editor started clean at "one"; the session had moved to "one, two".
    expect(editor.doc()).toEqual(doc("one", "two"));
    const state = editor.port.getState();
    const tr = state.tr.insertText("!", state.doc.content.size - 1);
    editor.port.dispatch(tr);
    expect(session.hasUnsynced()).toBe(true);
    expect(await session.flush()).toBe("saved");
    expect(server.doc()).toEqual(doc("one", "two!"));
    expect(session.hasUnsynced()).toBe(false);
    session.detach();
  });

  it("merges text typed alone over the session's snapshot and sends the merge", async () => {
    // Others appended `theirs` while this member edited the first paragraph before the handover.
    const server = fakeServer(doc("one", "two", "theirs"));
    const editor = fakePort(doc("one mine", "two"), { rev: 1, content: doc("one", "two") });
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {
        throw new Error("a disjoint insert must merge");
      },
      onFailure: (error) => {
        throw error as Error;
      },
    });
    const merged = editor.doc() as { content: { content: { text: string }[] }[] };
    const texts = merged.content.map((p) => p.content.map((t) => t.text).join(""));
    expect(texts).toEqual(["one mine", "two", "theirs"]);
    expect(sendableSteps(editor.port.getState())).not.toBeNull();
    await session.flush();
    expect(server.doc()).toEqual(doc("one mine", "two", "theirs"));
    session.detach();
  });

  it("keeps text it cannot merge as a draft and shows the session's version", async () => {
    const server = fakeServer(doc("THEIRS"));
    const editor = fakePort(doc("MINE"), { rev: 1, content: doc("base") });
    const diverged = vi.fn();
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: diverged,
      onFailure: (error) => {
        throw error as Error;
      },
    });
    expect(diverged).toHaveBeenCalledWith({
      reason: "merge-conflict",
      baseRev: 1,
      baseContent: doc("base"),
      content: doc("MINE"),
      // The session's own text, for a host that has to show the overlap before `bodies` has it.
      theirsContent: doc("THEIRS"),
    });
    expect(editor.doc()).toEqual(doc("THEIRS"));
    expect(session.hasUnsynced()).toBe(false);
    session.detach();
  });

  it("never reports a null base: an editor with no loaded body starts from the empty document", async () => {
    const server = fakeServer(doc("THEIRS"));
    const editor = fakePort(doc("MINE"), null);
    editor.port.isDirty = () => true;
    const diverged = vi.fn();
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: diverged,
      onFailure: (error) => {
        throw error as Error;
      },
    });
    expect(diverged).toHaveBeenCalledWith({
      reason: "merge-conflict",
      baseRev: 0,
      baseContent: { type: "doc", content: [{ type: "paragraph" }] },
      content: doc("MINE"),
      theirsContent: doc("THEIRS"),
    });
    session.detach();
  });

  it("hands the editor the server's confirmed text on detach, leaving unsent steps unsaved", async () => {
    const server = fakeServer(doc("one"));
    const editor = fakePort(doc("one"), { rev: 1, content: doc("one") });
    const rebase = vi.fn();
    editor.port.rebase = rebase;
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {},
      onFailure: () => {},
    });
    // Typed but never sent: the detach must not call these characters confirmed.
    const state = editor.port.getState();
    editor.port.dispatch(state.tr.insertText("!", state.doc.content.size - 1));
    expect(session.hasUnsynced()).toBe(true);
    session.detach();
    expect(rebase).toHaveBeenCalledWith(doc("one"));
  });

  it("detach removes the collab plugin and stops listening", async () => {
    const server = fakeServer(doc("one"));
    const editor = fakePort(doc("one"), { rev: 1, content: doc("one") });
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {},
      onFailure: () => {},
    });
    const before = editor.port.getState().plugins.length;
    session.detach();
    expect(editor.port.getState().plugins.length).toBe(before - 1);
    expect(await session.flush()).toBe("blocked");
  });

  it("reads the log past a stale snapshot before merging, so a same-block edit is a divergence", async () => {
    const server = fakeServer(doc("one"), { staleSnapshot: true });
    // Another editor already typed " theirs" after "one"; no snapshot has been taken since.
    const base = Node.fromJSON(editorSchema, doc("one"));
    const theirs = new Transform(base).insert(4, editorSchema.text(" theirs"));
    await server.api.submitSteps(1, {
      version: 1,
      clientId: "other",
      steps: theirs.steps.map((step) => JSON.stringify(step.toJSON())),
    });
    const editor = fakePort(doc("one mine"), { rev: 1, content: doc("one") });
    const diverged: unknown[] = [];
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: (edit) => diverged.push(edit),
      onFailure: (error) => {
        throw error as Error;
      },
    });
    expect(diverged).toHaveLength(1);
    // The editor holds the session's document, at the version that includes the other's step.
    expect(editor.doc()).toEqual(doc("one theirs"));
    expect(getVersion(editor.port.getState())).toBe(2);
    session.detach();
  });
});

const texts = (json: unknown) =>
  Node.fromJSON(editorSchema, json)
    .content.content.map((block) => block.textContent)
    .filter((text) => text !== "");

/** Appends a paragraph at the end, as typing would. */
const addParagraph = (port: CollabEditorPort, text: string) => {
  const state = port.getState();
  port.dispatch(
    state.tr.insert(
      state.doc.content.size,
      editorSchema.nodes.paragraph!.create(null, editorSchema.text(text)),
    ),
  );
};

/** Removes the paragraph that reads `text`. */
const removeParagraph = (tr: Transform, text: string) => {
  let from = 0;
  for (const block of tr.doc.content.content) {
    if (block.textContent === text) {
      tr.delete(from, from + block.nodeSize);
      return;
    }
    from += block.nodeSize;
  }
  throw new Error(`no paragraph ${text}`);
};

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

async function attached(initial: unknown = doc("one", "two")) {
  const server = fakeServer(initial);
  const editor = fakePort(initial, { rev: 1, content: initial });
  const rebase = vi.fn();
  editor.port.rebase = rebase;
  const onDiverged = vi.fn();
  const onFailure = vi.fn();
  const session = await attachDocCollab({
    api: server.api,
    port: editor.port,
    onDiverged,
    onFailure,
  });
  const collabPlugins = () => editor.port.getState().plugins.length;
  return { server, editor, session, rebase, onDiverged, onFailure, collabPlugins };
}

describe("confirmed baseline", () => {
  it("counts its own acknowledged steps, so a detach hands them back as saved", async () => {
    const { server, editor, session, rebase } = await attached();
    addParagraph(editor.port, "mine");
    expect(await session.flush()).toBe("saved");
    session.detach();
    expect(rebase).toHaveBeenCalledWith(server.doc());
    expect(texts(rebase.mock.calls[0]?.[0])).toEqual(["one", "two", "mine"]);
  });

  it("keeps a paragraph deleted when it was removed while the session was closing", async () => {
    const { server, editor, session, rebase, onDiverged } = await attached();
    addParagraph(editor.port, "mine");
    expect(await session.flush()).toBe("saved");
    // Someone else deletes it, and the session closes before this editor reads that step.
    server.edit((tr) => removeParagraph(tr, "mine"));
    server.reopen();
    // The old epoch's read answers `OT_INACTIVE`.
    server.publish(99);
    await settle();
    expect(server.calls.enterOt).toBe(2);
    await session.flush();
    expect(texts(server.doc())).toEqual(["one", "two"]);
    expect(texts(editor.doc())).toEqual(["one", "two"]);
    expect(onDiverged).not.toHaveBeenCalled();
    session.detach();
    expect(rebase).toHaveBeenLastCalledWith(server.doc());
  });

  it("counts an acknowledged part, not the typing still unsent behind it", async () => {
    const { server, editor, session, rebase } = await attached();
    const answer = gate();
    server.hold.submitted = answer.opened;
    addParagraph(editor.port, "first");
    const flushing = session.flush();
    await settle();
    addParagraph(editor.port, "second");
    // The second send never reaches the server.
    server.hold.refusal = new Error("offline");
    answer.open();
    await expect(flushing).resolves.toBe("blocked");
    session.detach();
    expect(texts(rebase.mock.calls[0]?.[0])).toEqual(["one", "two", "first"]);
    expect(texts(editor.doc())).toEqual(["one", "two", "first", "second"]);
  });

  it("keeps a deleted paragraph deleted when its acknowledgement arrives during re-entry", async () => {
    const { server, editor, session, rebase, onDiverged } = await attached();
    const answer = gate();
    server.hold.submitted = answer.opened;
    addParagraph(editor.port, "mine");
    const flushing = session.flush();
    await settle();
    // The server has the paragraph; someone deletes it and a new session opens before we hear back.
    server.edit((tr) => removeParagraph(tr, "mine"));
    server.reopen();
    session.observeEpoch(2);
    await settle();
    server.hold.submitted = undefined;
    answer.open();
    await flushing;
    await settle(10_000);
    expect(server.calls.enterOt).toBe(2);
    expect(texts(editor.doc())).toEqual(["one", "two"]);
    expect(texts(server.doc())).toEqual(["one", "two"]);
    expect(onDiverged).not.toHaveBeenCalled();
    expect(session.hasUnsynced()).toBe(false);
    session.detach();
    expect(rebase).toHaveBeenLastCalledWith(server.doc());
  });

  it("applies each sequence once when others write before the submit is answered", async () => {
    const { server, editor, session, rebase } = await attached();
    const answer = gate();
    server.hold.submitted = answer.opened;
    addParagraph(editor.port, "mine");
    const flushing = session.flush();
    await settle();
    server.edit((tr) =>
      tr.insert(0, editorSchema.nodes.paragraph!.create(null, editorSchema.text("theirs"))),
    );
    server.publish();
    await settle();
    server.hold.submitted = undefined;
    answer.open();
    expect(await flushing).toBe("saved");
    await settle();
    expect(editor.doc()).toEqual(server.doc());
    session.detach();
    expect(rebase).toHaveBeenCalledWith(server.doc());
    expect(texts(server.doc())).toEqual(["theirs", "one", "two", "mine"]);
  });
});

describe("terminal refusal", () => {
  const huge = "x".repeat(70_000);

  it.each([
    ["a step over the size cap", huge, undefined, 0],
    ["a submit the server calls invalid", "small", { data: { code: "VALIDATION" } }, 1],
  ])("keeps the text as a draft after %s and stops sending", async (_name, text, refusal, sent) => {
    const { server, editor, session, onDiverged, onFailure } = await attached();
    server.hold.refusal = refusal;
    addParagraph(editor.port, text);
    expect(await session.flush()).toBe("blocked");
    expect(onDiverged).toHaveBeenCalledTimes(1);
    expect(onDiverged).toHaveBeenCalledWith({
      reason: "rejected",
      baseRev: 1,
      baseContent: doc("one", "two"),
      content: editor.doc(),
      theirsContent: doc("one", "two"),
    });
    addParagraph(editor.port, "after");
    await settle(10_000);
    expect(await session.flush()).toBe("blocked");
    expect(session.hasUnsynced()).toBe(true);
    expect(server.calls.submit).toBe(sent);
    expect(onDiverged).toHaveBeenCalledTimes(1);
    expect(onFailure).not.toHaveBeenCalled();
    // What was typed after the refusal reaches the draft when the session is left.
    session.detach();
    expect(onDiverged).toHaveBeenCalledTimes(2);
    expect(texts(onDiverged.mock.calls[1]?.[0].content)).toEqual(["one", "two", text, "after"]);
  });
});

describe("after a terminal refusal", () => {
  const huge = "x".repeat(70_000);

  it("reads nothing more, so a remote delete cannot take the refused text away", async () => {
    const { server, editor, session, onDiverged } = await attached();
    const state = editor.port.getState();
    editor.port.dispatch(state.tr.insertText(huge, state.doc.content.size - 1));
    expect(await session.flush()).toBe("blocked");
    const kept = editor.doc();
    // Someone deletes the paragraph the paste sits in.
    server.edit((tr) => removeParagraph(tr, "two"));
    server.publish();
    await settle(10_000);
    expect(editor.doc()).toEqual(kept);
    expect(await session.flush()).toBe("blocked");
    expect(session.hasUnsynced()).toBe(true);
    session.detach();
    expect(onDiverged.mock.calls.at(-1)?.[0].content).toEqual(kept);
    expect(texts(editor.doc())).toEqual(["one", `two${huge}`]);
  });
});

describe("a remote delete racing a refusal", () => {
  /** Appends `text` to the paragraph "two", which the other editor then deletes. */
  const typeInTwo = (port: CollabEditorPort, text: string) => {
    const state = port.getState();
    port.dispatch(state.tr.insertText(text, state.doc.content.size - 1));
  };

  it("keeps an oversized paste the delete reaches before the next send", async () => {
    const { server, editor, session, onDiverged } = await attached();
    const huge = "x".repeat(70_000);
    typeInTwo(editor.port, huge);
    const kept = editor.doc();
    server.edit((tr) => removeParagraph(tr, "two"));
    server.publish();
    await settle(10_000);
    expect(editor.doc()).toEqual(kept);
    expect(await session.flush()).toBe("blocked");
    expect(onDiverged).toHaveBeenCalledTimes(1);
    expect(onDiverged.mock.calls[0]?.[0]).toMatchObject({ reason: "rejected", content: kept });
    session.detach();
  });

  it("keeps the text of a submit the delete reaches before the server refuses it", async () => {
    const { server, editor, session, onDiverged } = await attached();
    const answer = gate();
    server.hold.submitted = answer.opened;
    server.hold.refusal = { data: { code: "VALIDATION" } };
    typeInTwo(editor.port, " mine");
    const kept = editor.doc();
    const flushing = session.flush();
    await settle();
    server.edit((tr) => removeParagraph(tr, "two"));
    // A second write, so the version passes the one the unanswered submit would produce.
    server.edit((tr) => tr.insert(1, editorSchema.text("!")));
    server.publish();
    await settle(10_000);
    expect(editor.doc()).toEqual(kept);
    answer.open();
    await expect(flushing).resolves.toBe("blocked");
    await settle(10_000);
    expect(editor.doc()).toEqual(kept);
    expect(onDiverged).toHaveBeenCalledTimes(1);
    expect(onDiverged.mock.calls[0]?.[0]).toMatchObject({ reason: "rejected", content: kept });
    session.detach();
  });

  it("moves the draft's base on when an earlier submit is accepted after the refusal", async () => {
    const { server, editor, session, onDiverged } = await attached();
    const answer = gate();
    server.hold.submitted = answer.opened;
    addParagraph(editor.port, "first");
    const flushing = session.flush();
    await settle();
    addParagraph(editor.port, "x".repeat(70_000));
    answer.open();
    await expect(flushing).resolves.toBe("blocked");
    expect(texts(onDiverged.mock.calls.at(-1)?.[0].baseContent)).toEqual(["one", "two", "first"]);
    expect(onDiverged.mock.calls.at(-1)?.[0].content).toEqual(editor.doc());
    session.detach();
  });
});

describe("first entry", () => {
  const start = (server: ReturnType<typeof fakeServer>) => {
    const editor = fakePort(doc("one"), { rev: 1, content: doc("one") });
    const onFailure = vi.fn();
    const attaching = attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {
        throw new Error("no divergence expected");
      },
      onFailure,
    });
    return { editor, onFailure, attaching };
  };

  it("enters the new session when the epoch changes between snapshot and steps", async () => {
    const server = fakeServer(doc("one"));
    server.hold.afterSnapshot = () => {
      server.hold.afterSnapshot = undefined;
      server.reopen();
    };
    const { editor, onFailure, attaching } = start(server);
    const session = await attaching;
    expect(server.calls.enterOt).toBe(2);
    addParagraph(editor.port, "mine");
    expect(await session.flush()).toBe("saved");
    expect(server.doc()).toEqual(editor.doc());
    expect(onFailure).not.toHaveBeenCalled();
    session.detach();
  });

  it("gives up on a session that closes under every entry", async () => {
    const server = fakeServer(doc("one"));
    server.hold.afterSnapshot = () => server.reopen();
    const { editor, attaching } = start(server);
    await expect(attaching).rejects.toMatchObject(inactive());
    expect(server.calls.enterOt).toBe(4);
    expect(editor.port.getState().plugins).toHaveLength(0);
  });
});

describe("re-entry", () => {
  it("is blocked and unsynced while the new session is being entered", async () => {
    const { server, session, collabPlugins } = await attached();
    const before = collabPlugins();
    const enter = gate();
    server.hold.enter = enter.opened;
    server.reopen();
    session.observeEpoch(2);
    expect(session.hasUnsynced()).toBe(true);
    expect(await session.flush()).toBe("blocked");
    enter.open();
    await settle();
    expect(session.hasUnsynced()).toBe(false);
    expect(await session.flush()).toBe("clean");
    expect(collabPlugins()).toBe(before);
    session.detach();
  });

  it("resolves a flush that was in flight when the session was torn down", async () => {
    const { server, editor, session } = await attached();
    const answer = gate();
    const enter = gate();
    server.hold.submitted = answer.opened;
    addParagraph(editor.port, "mine");
    const flushing = session.flush();
    await settle();
    server.hold.enter = enter.opened;
    server.reopen();
    session.observeEpoch(2);
    answer.open();
    await expect(flushing).resolves.toBe("blocked");
    enter.open();
    await settle();
    expect(texts(editor.doc())).toEqual(["one", "two", "mine"]);
    session.detach();
  });

  it("re-enters for a newer epoch only, one session at a time", async () => {
    const { server, session, collabPlugins } = await attached();
    const before = collabPlugins();
    // Our own `enterOt` showing up on the doc, a stale answer, and no session known.
    session.observeEpoch(1);
    session.observeEpoch(0);
    session.observeEpoch(undefined);
    await settle();
    expect(server.calls.enterOt).toBe(1);

    const enter = gate();
    server.hold.enter = enter.opened;
    server.reopen();
    session.observeEpoch(2);
    session.observeEpoch(2);
    server.reopen();
    session.observeEpoch(3);
    enter.open();
    await settle();
    expect(server.calls.enterOt).toBe(2);
    session.observeEpoch(3);
    await settle();
    expect(server.calls.enterOt).toBe(2);
    expect(collabPlugins()).toBe(before);
    session.detach();
  });

  it("goes round again when the session just entered is already closed", async () => {
    const { server, editor, session, onFailure } = await attached();
    server.hold.subscribed = (watcher) => {
      server.hold.subscribed = undefined;
      server.reopen();
      watcher.onError(inactive());
    };
    server.reopen();
    session.observeEpoch(2);
    await settle();
    expect(server.calls.enterOt).toBe(3);
    addParagraph(editor.port, "mine");
    expect(await session.flush()).toBe("saved");
    expect(server.doc()).toEqual(editor.doc());
    expect(onFailure).not.toHaveBeenCalled();
    session.detach();
  });

  it.each(["a first entry", "a re-entry"])(
    "keeps a closed answer that lands as %s is finishing",
    async (when) => {
      // The watch answers a few microtasks after the subscribe, at every depth up to past the end.
      for (let hops = 0; hops < 8; hops += 1) {
        const server = fakeServer(doc("one"));
        const editor = fakePort(doc("one"), { rev: 1, content: doc("one") });
        const onFailure = vi.fn();
        const closeSoon = () => {
          server.hold.subscribed = (watcher) => {
            server.hold.subscribed = undefined;
            server.reopen();
            let later = Promise.resolve();
            for (let i = 0; i < hops; i += 1) later = later.then(() => {});
            void later.then(() => watcher.onError(inactive()));
          };
        };
        if (when === "a first entry") closeSoon();
        const session = await attachDocCollab({
          api: server.api,
          port: editor.port,
          onDiverged: () => {},
          onFailure,
        });
        if (when === "a re-entry") {
          closeSoon();
          server.reopen();
          session.observeEpoch(2);
        }
        await settle(10_000);
        expect(server.calls.enterOt, `after ${hops} hops`).toBe(when === "a first entry" ? 2 : 3);
        expect(session.hasUnsynced()).toBe(false);
        addParagraph(editor.port, "mine");
        expect(await session.flush(), `after ${hops} hops`).toBe("saved");
        expect(onFailure).not.toHaveBeenCalled();
        session.detach();
      }
    },
  );

  it("stops going round when every session entered is already closed", async () => {
    const { server, session, onFailure, collabPlugins } = await attached();
    const before = collabPlugins();
    server.hold.subscribed = (watcher) => {
      server.reopen();
      watcher.onError(inactive());
    };
    server.reopen();
    session.observeEpoch(2);
    await settle(10_000);
    expect(server.calls.enterOt).toBe(5);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(collabPlugins()).toBe(before - 1);
    expect(await session.flush()).toBe("blocked");
    expect(session.hasUnsynced()).toBe(true);
    session.detach();
  });

  it("leaves nothing mounted when it is detached while recovering", async () => {
    const { server, session, collabPlugins } = await attached();
    const before = collabPlugins();
    const enter = gate();
    server.hold.enter = enter.opened;
    server.reopen();
    session.observeEpoch(2);
    session.detach();
    enter.open();
    await settle();
    expect(collabPlugins()).toBe(before - 1);
    expect(server.calls.watch).toBe(1);
  });

  it("recovers from a watch that says the session closed", async () => {
    const { server, session, onFailure } = await attached();
    server.reopen();
    server.fail(inactive());
    await settle();
    expect(server.calls.enterOt).toBe(2);
    expect(session.hasUnsynced()).toBe(false);
    expect(onFailure).not.toHaveBeenCalled();
    session.detach();
  });

  it("subscribes again after a passing watch error, and reports one that stays", async () => {
    const { server, session, onFailure, collabPlugins } = await attached();
    const before = collabPlugins();
    const error = new Error("server fault");
    server.fail(error);
    await settle(DOCS_OT_WATCH_RETRY_MS);
    expect(server.calls.watch).toBe(2);
    expect(onFailure).not.toHaveBeenCalled();
    server.fail(error);
    await settle(DOCS_OT_WATCH_RETRY_MS);
    server.fail(error);
    await settle(DOCS_OT_WATCH_RETRY_MS);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(error);
    expect(server.calls.watch).toBe(3);
    expect(server.calls.enterOt).toBe(1);
    expect(collabPlugins()).toBe(before);
    session.detach();
  });

  it.each(["the watch", "a submit"])(
    "stops for good on lost access told by %s, and says so once",
    async (source) => {
      const { server, editor, session, onFailure, collabPlugins } = await attached();
      const before = collabPlugins();
      const error = { data: { code: "FORBIDDEN" } };
      if (source === "the watch") server.fail(error);
      else {
        server.hold.refusal = error;
        addParagraph(editor.port, "mine");
      }
      await settle(10_000);
      const sent = server.calls.submit;
      expect(await session.flush()).toBe("blocked");
      addParagraph(editor.port, "after");
      server.fail(error);
      await settle(10_000);
      expect(await session.flush()).toBe("blocked");
      expect(session.hasUnsynced()).toBe(true);
      expect(server.calls.submit).toBe(sent);
      expect(server.calls.watch).toBe(1);
      expect(collabPlugins()).toBe(before - 1);
      expect(onFailure).toHaveBeenCalledTimes(1);
      expect(onFailure).toHaveBeenCalledWith(error);
      session.detach();
    },
  );
});

describe("after lost access", () => {
  const forbidden = { data: { code: "FORBIDDEN" } };

  it("ignores a newer epoch: no new session, no send, no second report", async () => {
    const { server, editor, session, onFailure, collabPlugins } = await attached();
    const before = collabPlugins();
    addParagraph(editor.port, "mine");
    server.fail(forbidden);
    await settle();
    server.reopen();
    session.observeEpoch(2);
    await settle(10_000);
    expect(server.calls.enterOt).toBe(1);
    expect(server.calls.submit).toBe(0);
    expect(collabPlugins()).toBe(before - 1);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(await session.flush()).toBe("blocked");
    expect(session.hasUnsynced()).toBe(true);
    session.detach();
  });

  it("stays lost when it was the re-entry that was refused", async () => {
    const { server, session, onFailure } = await attached();
    server.hold.denied = forbidden;
    server.reopen();
    session.observeEpoch(2);
    await settle();
    server.reopen();
    session.observeEpoch(3);
    await settle(10_000);
    expect(server.calls.enterOt).toBe(2);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(session.hasUnsynced()).toBe(true);
    session.detach();
  });

  it("does not go round again for an epoch seen before the access was lost", async () => {
    const { server, session, onFailure, collabPlugins } = await attached();
    const before = collabPlugins();
    server.hold.subscribed = (watcher) => {
      server.hold.subscribed = undefined;
      server.reopen();
      session.observeEpoch(3);
      watcher.onError(forbidden);
    };
    server.reopen();
    session.observeEpoch(2);
    await settle(10_000);
    expect(server.calls.enterOt).toBe(2);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(collabPlugins()).toBe(before - 1);
    session.detach();
  });
});

describe("a session that keeps closing", () => {
  it("is given up on, and a later epoch is still entered", async () => {
    const { server, editor, session, onFailure, collabPlugins } = await attached();
    const before = collabPlugins();
    // Closes again each time it is entered, with no version read in between.
    for (let i = 0; i < 4; i += 1) {
      server.reopen();
      server.fail(inactive());
      await settle();
    }
    expect(server.calls.enterOt).toBe(4);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(collabPlugins()).toBe(before - 1);
    expect(await session.flush()).toBe("blocked");

    addParagraph(editor.port, "mine");
    server.reopen();
    session.observeEpoch(6);
    await settle(10_000);
    expect(server.calls.enterOt).toBe(5);
    // The re-entry merged the text typed meanwhile and has sent it.
    expect(await session.flush()).toBe("clean");
    expect(texts(server.doc())).toEqual(["one", "two", "mine"]);
    expect(onFailure).toHaveBeenCalledTimes(1);
    session.detach();
  });
});

describe("a refusal while a session is being entered", () => {
  it("does not go round again for a newer epoch", async () => {
    const { server, editor, session, onDiverged } = await attached();
    const enter = gate();
    server.hold.enter = enter.opened;
    server.reopen();
    session.observeEpoch(3);
    await settle();
    // Typed with nothing attached: the new session finds it too large as soon as it takes it.
    addParagraph(editor.port, "x".repeat(70_000));
    let settling: ReturnType<typeof vi.spyOn> | undefined;
    onDiverged.mockImplementationOnce(() => {
      const made = vi.mocked(createOtSyncController).mock.results.at(-1)!;
      settling = vi.spyOn(made.value as ReturnType<typeof createOtSyncController>, "settle");
    });
    enter.open();
    await settle(10_000);
    expect(onDiverged).toHaveBeenCalledTimes(1);
    expect(settling).not.toHaveBeenCalled();
    expect(await session.flush()).toBe("blocked");
    session.detach();
  });
});

describe("unsent typing under another editor's edits", () => {
  const initial = doc("top", "middle", "bottom", "end");

  /** A second editor on the same server. */
  async function peer(server: ReturnType<typeof fakeServer>) {
    const editor = fakePort(server.doc(), { rev: 1, content: server.doc() });
    const session = await attachDocCollab({
      api: server.api,
      port: editor.port,
      onDiverged: () => {
        throw new Error("no divergence expected");
      },
      onFailure: (error) => {
        throw error as Error;
      },
    });
    return { editor, session };
  }

  it.each(["the typing", "the other edit"])(
    "survives distant edits above and below it (%s reaches the server first)",
    async (first) => {
      const server = fakeServer(initial);
      const mine = await peer(server);
      const theirs = await peer(server);
      // Mine: typing in the middle, unsent. Theirs: the whole-body rewrite of a remote write.
      const state = mine.editor.port.getState();
      const middle = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize - 1;
      mine.editor.port.dispatch(state.tr.insertText(" typed", middle));
      const target = Node.fromJSON(editorSchema, doc("top!", "middle", "bottom", "end!"));
      const diff = docDiffTransform(theirs.editor.port.getState().doc, target)!;
      const tr = theirs.editor.port.getState().tr;
      for (const step of diff.steps) tr.step(step);
      theirs.editor.port.dispatch(tr);

      const order = first === "the typing" ? [mine, theirs] : [theirs, mine];
      for (const each of order) expect(await each.session.flush()).toBe("saved");
      server.publish();
      await settle(DOCS_OT_REMOTE_PULL_MS);

      const expected = ["top!", "middle typed", "bottom", "end!"];
      expect(texts(server.doc())).toEqual(expected);
      expect(texts(mine.editor.doc())).toEqual(expected);
      expect(texts(theirs.editor.doc())).toEqual(expected);
      mine.session.detach();
      theirs.session.detach();
    },
  );
});
