import { editorSchema } from "@rumik/markdown/schema";
import { EditorState, type Plugin, type Transaction } from "@tiptap/pm/state";
import { Node } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { getVersion, sendableSteps } from "prosemirror-collab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocCollabApi } from "./doc-collab-api";
import { attachDocCollab, type CollabEditorPort } from "./doc-collab-session";

const doc = (...paragraphs: string[]) => ({
  type: "doc",
  content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
});

/** A component server with Convex's semantics: a stale `submitSteps` answers `needs-rebase`. */
function fakeServer(initial: unknown, options: { staleSnapshot?: boolean } = {}) {
  let current = Node.fromJSON(editorSchema, initial);
  const seedJson = JSON.stringify(initial);
  const log: { step: string; clientId: string | number }[] = [];
  const api: DocCollabApi = {
    enterOt: async () => ({ otEpoch: 1, baseBodyRev: 1 }),
    // A stale snapshot is the normal case between two compactions: version 1 plus a log.
    getSnapshot: async () =>
      options.staleSnapshot === true
        ? { content: seedJson, version: 1 }
        : { content: JSON.stringify(current.toJSON()), version: log.length + 1 },
    getSteps: async (_epoch, version) => {
      const slice = log.slice(version - 1);
      return {
        steps: slice.map((entry) => entry.step),
        clientIds: slice.map((entry) => entry.clientId),
        version: log.length + 1,
      };
    },
    submitSteps: async (_epoch, args) => {
      if (args.version !== log.length + 1) {
        const missed = log.slice(args.version - 1);
        return {
          status: "needs-rebase",
          steps: missed.map((entry) => entry.step),
          clientIds: missed.map((entry) => entry.clientId),
        };
      }
      for (const raw of args.steps) {
        const result = Step.fromJSON(editorSchema, JSON.parse(raw)).apply(current);
        if (result.doc === null) throw new Error("bad step");
        current = result.doc;
        log.push({ step: raw, clientId: args.clientId });
      }
      return { status: "synced" };
    },
    submitSnapshot: async () => null,
    mergeIncoming: async () => ({ content: null }),
    heartbeat: async () => ({ sessionToken: "t" }),
    leave: async () => null,
    watchLatestVersion: () => () => {},
    watchPresence: () => () => {},
  };
  return { api, doc: () => current.toJSON() as unknown };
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
