import { editorSchema, prosemirrorToMarkdown } from "@rumik/markdown";
import { history, undo as historyUndo, redo as historyRedo } from "@tiptap/pm/history";
import { Node } from "@tiptap/pm/model";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import { Step, Transform } from "@tiptap/pm/transform";
import { collab, getVersion, sendableSteps } from "prosemirror-collab";
import { vi } from "vitest";
import { blockStart, captureMoveIntent, planBlockMove, type MoveIntent } from "./block-move";
import { commitBlockMove, type MoveResult } from "./block-move-commit";
import type { DocCollabApi } from "./doc-collab-api";
import {
  createOtSyncController,
  type ClientId,
  type OtSyncController,
  type OtTransport,
} from "./ot-sync-controller";

/**
 * Test harness of the block-move experiment: a server with the component's exact submit rule, and
 * clients that run the REAL `createOtSyncController` and `prosemirror-collab` rebase over it.
 *
 * The server is the one rule of `@convex-dev/prosemirror-sync`'s `submitSteps`: a submit at a
 * version older than the log answers `needs-rebase` with every step after it, and the rebase
 * happens on the client. The Convex wrappers add the version bound (`requireStepVersion`) and a
 * parse of every step against the editor schema, both mirrored here. The real component answers the
 * same on the convex-api side (`blockMoveSteps.test.ts` there submits these steps to it).
 */
export type Json = Record<string, unknown>;

export const para = (text: string): Json => ({
  type: "paragraph",
  content: text === "" ? [] : [{ type: "text", text }],
});
export const docOf = (...blocks: Array<string | Json>): Json => ({
  type: "doc",
  content: blocks.map((block) => (typeof block === "string" ? para(block) : block)),
});

/** The text of every top-level block, in order. */
export const textsOf = (doc: Node): string[] =>
  Array.from({ length: doc.childCount }, (_, index) => doc.child(index).textContent);

export const markdownOf = (doc: Node): string =>
  prosemirrorToMarkdown({ frontmatter: null, content: doc.toJSON() as never });

export function createServer(initial: Json) {
  const seed = Node.fromJSON(editorSchema, initial);
  const log: Array<{ step: string; clientId: ClientId }> = [];
  let current = seed;
  const replay = (): Node => {
    const transform = new Transform(seed);
    for (const entry of log) transform.step(Step.fromJSON(editorSchema, JSON.parse(entry.step)));
    return transform.doc;
  };
  return {
    log,
    /** The version the next step would extend: 1 plus the log length, as the component counts. */
    version: () => log.length + 1,
    doc: () => current,
    /** The body a materialization writes: the seed plus every step of the log. */
    persisted: replay,
    markdown: () => markdownOf(replay()),
    seedJson: () => seed.toJSON() as Json,
    async submit(args: { version: number; clientId: ClientId; steps: string[] }) {
      if (args.version < 1 || args.version > log.length + 1) throw new Error("bad version");
      const after = log.slice(args.version - 1);
      if (after.length > 0) {
        return {
          status: "needs-rebase" as const,
          steps: after.map((entry) => entry.step),
          clientIds: after.map((entry) => entry.clientId),
        };
      }
      let next = current;
      for (const raw of args.steps) {
        const result = Step.fromJSON(editorSchema, JSON.parse(raw)).apply(next);
        if (result.doc === null) throw new Error(`a step does not apply: ${result.failed}`);
        next = result.doc;
      }
      current = next;
      for (const raw of args.steps) log.push({ step: raw, clientId: args.clientId });
      return { status: "synced" as const };
    },
    async getSteps(version: number) {
      const slice = log.slice(version - 1);
      return {
        steps: slice.map((entry) => entry.step),
        clientIds: slice.map((entry) => entry.clientId),
        version: log.length + 1,
      };
    },
  };
}
export type Server = ReturnType<typeof createServer>;

/** The `DocCollabApi` of a server, so `attachDocCollab` (the solo -> OT handover) runs over it. */
export function serverApi(server: Server): DocCollabApi {
  return {
    enterOt: async () => ({ otEpoch: 1, baseBodyRev: 1 }),
    getSnapshot: async () => ({
      content: JSON.stringify(server.seedJson()),
      version: 1,
    }),
    getSteps: async (_epoch, version) => server.getSteps(version),
    submitSteps: async (_epoch, args) => server.submit(args),
    submitSnapshot: async () => null,
    mergeIncoming: async () => ({ content: null }),
    heartbeat: async () => ({ sessionToken: "t" }),
    leave: async () => null,
    watchLatestVersion: () => () => {},
    watchPresence: () => () => {},
  };
}

/** Lets promise chains (a pull, a submit) finish under fake timers. */
export const settle = async () => {
  for (let i = 0; i < 30; i += 1) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
};

export function createClient(server: Server, id: string, options: { history?: boolean } = {}) {
  let state = EditorState.create({
    doc: server.doc(),
    plugins: [
      collab({ version: server.version(), clientID: id }),
      ...(options.history === true ? [history()] : []),
    ],
  });
  const dispatch = (tr: Transaction) => {
    state = state.apply(tr);
  };
  const net = {
    offline: false,
    before: null as Promise<void> | null,
    after: null as Promise<void> | null,
    submits: 0,
  };
  const raw: OtTransport = {
    async submitSteps(args) {
      if (net.offline) throw new Error("offline");
      net.submits += 1;
      await net.before;
      const result = await server.submit(args);
      await net.after;
      return result;
    },
    async getSteps(version) {
      if (net.offline) throw new Error("offline");
      return server.getSteps(version);
    },
  };
  const host = { getState: () => state, dispatch };
  const errors: unknown[] = [];
  const controller: OtSyncController = createOtSyncController({
    schema: editorSchema,
    host,
    transport: raw,
    batch: { quietMs: 400, maxWaitMs: 1_000 },
    onError: (error) => errors.push(error),
  });

  const edit = (build: (tr: Transaction) => void) => {
    const tr = state.tr;
    build(tr);
    dispatch(tr);
    controller.localChange();
  };

  /** Holds the next submit until released: before the server sees it, or after it answered. */
  const hold = (where: "before" | "after") => {
    let release = () => {};
    net[where] = new Promise<void>((resolve) => {
      release = () => {
        net[where] = null;
        resolve();
      };
    });
    return release;
  };

  return {
    id,
    net,
    errors,
    controller,
    get state() {
      return state;
    },
    doc: () => state.doc,
    texts: () => textsOf(state.doc),
    version: () => getVersion(state),
    pending: () => sendableSteps(state)?.steps.length ?? 0,

    /** Types at the end of block `index`. */
    append(index: number, text: string) {
      const at = blockStart(state.doc, index) + state.doc.child(index).nodeSize - 1;
      edit((tr) => tr.insertText(text, at));
    },
    prepend(index: number, text: string) {
      edit((tr) => tr.insertText(text, blockStart(state.doc, index) + 1));
    },
    remove(index: number) {
      const from = blockStart(state.doc, index);
      edit((tr) => tr.delete(from, from + state.doc.child(index).nodeSize));
    },
    insertBlock(index: number, text: string) {
      edit((tr) => tr.insert(blockStart(state.doc, index), editorSchema.nodeFromJSON(para(text))));
    },

    /** A move written as deletion plus insertion: the encoding the spec warns about. */
    moveNaive(from: number, to: number) {
      const node = state.doc.child(from);
      edit((tr) => {
        const start = blockStart(tr.doc, from);
        tr.delete(start, start + node.nodeSize);
        // After the delete, index `to` is the position the block must take.
        tr.insert(blockStart(tr.doc, to), node);
      });
    },
    /** The retained-block encoding applied like ordinary typing: pending, rebased by the controller. */
    moveRetained(from: number, to: number) {
      const plan = planBlockMove(state.doc, from, to);
      if (!plan.ok) throw new Error(plan.reason);
      edit((tr) => {
        for (const step of plan.steps) tr.step(step);
      });
    },
    /** What the person asked for, anchored on the document they see now. */
    intentFor(from: number, to: number) {
      const intent = captureMoveIntent(state.doc, from, to);
      if (intent === null) throw new Error("not a move");
      return intent;
    },
    /** Commits an intent at the head version: the guarded path. */
    async commit(intent: MoveIntent): Promise<MoveResult> {
      const result = await commitBlockMove({ host, transport: raw, intent, clientId: id });
      controller.localChange();
      return result;
    },
    /** Flush, capture, commit: what a keyboard move does. */
    async moveGuarded(from: number, to: number): Promise<MoveResult> {
      await controller.flushNow();
      return this.commit(this.intentFor(from, to));
    },

    undo() {
      historyUndo(state, dispatch);
      controller.localChange();
    },
    redo() {
      historyRedo(state, dispatch);
      controller.localChange();
    },

    /** Sends everything pending (and catches up first). */
    send: () => controller.flushNow(),
    /** Reads what others wrote, as the version subscription does. */
    async pull() {
      controller.remoteVersion(server.version());
      await settle();
    },
    hold,
    dispose: () => controller.dispose(),
  };
}
export type Client = ReturnType<typeof createClient>;

/** All clients and the persisted body agree; returns the common block texts. */
export function convergedTexts(server: Server, ...clients: Client[]): string[] {
  const expected = JSON.stringify(server.persisted().toJSON());
  for (const client of clients) {
    if (JSON.stringify(client.doc().toJSON()) !== expected) {
      throw new Error(
        `diverged: ${client.id} has ${JSON.stringify(client.texts())}, ` +
          `server has ${JSON.stringify(textsOf(server.persisted()))}`,
      );
    }
    if (client.pending() !== 0) throw new Error(`${client.id} still has unsent steps`);
  }
  return textsOf(server.persisted());
}

/** Brings every client to rest: send, then pull, twice, so rebased answers settle. */
export async function quiesce(...clients: Client[]) {
  for (let round = 0; round < 3; round += 1) {
    for (const client of clients) {
      await client.send();
      await client.pull();
    }
  }
}

/** An editor port for `attachDocCollab`: the solo editor of the handover (a plain editor state). */
export function createSoloPort(options: { local: Json; loaded: Json }): {
  port: import("./doc-collab-session").CollabEditorPort;
  state: () => EditorState;
  dispatch: (tr: Transaction) => void;
} {
  let state = EditorState.create({
    doc: Node.fromJSON(editorSchema, options.local),
    plugins: [history()],
  });
  const listeners = new Set<() => void>();
  const loadedJson = JSON.stringify(options.loaded);
  const dispatch = (tr: Transaction) => {
    state = state.apply(tr);
    if (tr.docChanged) for (const listener of listeners) listener();
  };
  return {
    state: () => state,
    dispatch,
    port: {
      getState: () => state,
      dispatch,
      registerPlugin(plugin) {
        state = state.reconfigure({ plugins: [...state.plugins, plugin] });
      },
      unregisterPlugin(key) {
        state = state.reconfigure({
          plugins: state.plugins.filter((plugin) => plugin.spec.key !== key),
        });
      },
      onUpdate(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getLoaded: () => ({ rev: 1, content: options.loaded }),
      isDirty: () => JSON.stringify(state.doc.toJSON()) !== loadedJson,
      notifyChanged: () => {},
    },
  };
}
