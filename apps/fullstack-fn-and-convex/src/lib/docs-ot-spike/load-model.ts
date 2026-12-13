import { collab } from "prosemirror-collab";
import { EditorState, type Transaction } from "@tiptap/pm/state";
import type { Node, Schema } from "@tiptap/pm/model";
import {
  createOtSyncController,
  type ClientId,
  type OtSyncController,
  type OtTransport,
} from "./ot-sync-controller";

/**
 * Layer 7.0 spike: a deterministic model of N typists on one document, driven by the real
 * `createOtSyncController` and a fake component server with Convex's semantics (`submitSteps` at a
 * stale version answers `needs-rebase`; a `latestVersion` subscription reruns once per subscriber
 * per version bump). It counts function calls; it does not measure I/O bytes or OCC, which only the
 * live deployment and Log Streams can.
 */
export type LoadModelOptions = {
  schema: Schema;
  seed: Node;
  editors: number;
  durationMs: number;
  /** Characters per second one typist produces; 60 WPM at 5 characters per word is 5. */
  charsPerSecond: number;
  batch: { quietMs: number; maxWaitMs: number };
  /** `OtSyncOptions.remotePullMs`. */
  remotePullMs?: number;
  /** One-way latency of a function call. */
  latencyMs: number;
  heartbeatMs: number;
  /** A tick function that advances the clock (fake timers) and flushes microtasks. */
  advance: (ms: number) => Promise<void>;
};

export type LoadModelResult = {
  durationMs: number;
  submitSteps: number;
  getSteps: number;
  snapshots: number;
  heartbeats: number;
  /** Function calls a client starts: `submitSteps` + `getSteps` + snapshots + heartbeats. */
  clientCalls: number;
  /** Re-executions of the `latestVersion` query for every subscriber on every version bump. */
  subscriptionReruns: number;
  needsRebase: number;
  perMinute: { clientCalls: number; withReruns: number };
  converged: boolean;
  keystrokes: number;
  typedCharsInDoc: number;
};

class FakeComponent {
  steps: string[] = [];
  clientIds: ClientId[] = [];
  listeners = new Set<(version: number) => void>();
  needsRebase = 0;
  reruns = 0;
  submit(version: number, clientId: ClientId, steps: string[]) {
    if (version !== this.steps.length) {
      this.needsRebase += 1;
      return {
        status: "needs-rebase" as const,
        steps: this.steps.slice(version),
        clientIds: this.clientIds.slice(version),
      };
    }
    this.steps.push(...steps);
    this.clientIds.push(...steps.map(() => clientId));
    for (const listener of this.listeners) {
      this.reruns += 1;
      listener(this.steps.length);
    }
    return { status: "synced" as const };
  }
}

export async function runLoadModel(o: LoadModelOptions): Promise<LoadModelResult> {
  const server = new FakeComponent();
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  let heartbeats = 0;

  type Peer = {
    state: EditorState;
    controller: OtSyncController;
    typed: number;
  };
  const peers: Peer[] = [];

  for (let i = 0; i < o.editors; i += 1) {
    const peer = {
      state: EditorState.create({ doc: o.seed, plugins: [collab({ clientID: `editor-${i}` })] }),
      typed: 0,
    } as Peer;
    const transport: OtTransport = {
      async submitSteps({ version, clientId, steps }) {
        await delay(o.latencyMs);
        const result = server.submit(version, clientId, steps);
        await delay(o.latencyMs);
        return result;
      },
      async getSteps(version) {
        await delay(o.latencyMs);
        const result = {
          steps: server.steps.slice(version),
          clientIds: server.clientIds.slice(version),
          version,
        };
        await delay(o.latencyMs);
        return result;
      },
      async submitSnapshot() {
        await delay(o.latencyMs);
      },
    };
    peer.controller = createOtSyncController({
      schema: o.schema,
      host: {
        getState: () => peer.state,
        dispatch: (tr: Transaction) => {
          peer.state = peer.state.apply(tr);
        },
      },
      transport,
      batch: o.batch,
      ...(o.remotePullMs === undefined ? {} : { remotePullMs: o.remotePullMs }),
      onError: (error) => {
        throw error;
      },
    });
    server.listeners.add((version) => {
      // The subscription pushes after the commit has propagated.
      setTimeout(() => peer.controller.remoteVersion(version), o.latencyMs);
    });
    peers.push(peer);
  }

  // Typists and heartbeats, on one 100 ms clock.
  const tickMs = 100;
  const keystrokeEveryMs = 1_000 / o.charsPerSecond;
  const nextKey = peers.map((_, i) => (i * keystrokeEveryMs) / peers.length);
  const nextBeat = peers.map((_, i) => (i * o.heartbeatMs) / peers.length);
  let keystrokes = 0;

  for (let now = 0; now < o.durationMs; now += tickMs) {
    peers.forEach((peer, i) => {
      while (nextKey[i]! <= now) {
        // Type at the end of this editor's own paragraph (paragraph i, or the last one).
        const index = Math.min(i, peer.state.doc.childCount - 1);
        let pos = 0;
        for (let k = 0; k <= index; k += 1) pos += peer.state.doc.child(k).nodeSize;
        peer.state = peer.state.apply(peer.state.tr.insertText("x", pos - 1));
        peer.typed += 1;
        keystrokes += 1;
        peer.controller.localChange();
        nextKey[i]! += keystrokeEveryMs;
      }
      while (nextBeat[i]! <= now) {
        heartbeats += 1;
        nextBeat[i]! += o.heartbeatMs;
      }
    });
    await o.advance(tickMs);
  }

  // The clock is fake: advance it while the final flushes (blur / unmount) are in flight.
  for (let round = 0; round < 2; round += 1) {
    const flushed = Promise.all(peers.map((peer) => peer.controller.flushNow()));
    await o.advance(o.latencyMs * 8 + 2_000 + (o.remotePullMs ?? 0));
    await flushed;
  }

  const stats = peers.reduce(
    (sum, { controller }) => ({
      submit: sum.submit + controller.stats.submitCalls,
      get: sum.get + controller.stats.getStepsCalls,
      snap: sum.snap + controller.stats.snapshotCalls,
    }),
    { submit: 0, get: 0, snap: 0 },
  );
  const first = peers[0]!.state.doc;
  const converged = peers.every((peer) => peer.state.doc.eq(first));
  let typedCharsInDoc = 0;
  first.descendants((node) => {
    if (node.isText) typedCharsInDoc += (node.text!.match(/x/g) ?? []).length;
  });
  for (const peer of peers) peer.controller.dispose();

  const minutes = o.durationMs / 60_000;
  const clientCalls = stats.submit + stats.get + stats.snap + heartbeats;
  return {
    durationMs: o.durationMs,
    submitSteps: stats.submit,
    getSteps: stats.get,
    snapshots: stats.snap,
    heartbeats,
    clientCalls,
    subscriptionReruns: server.reruns,
    needsRebase: server.needsRebase,
    perMinute: {
      clientCalls: Math.round(clientCalls / minutes),
      withReruns: Math.round((clientCalls + server.reruns) / minutes),
    },
    converged,
    keystrokes,
    typedCharsInDoc,
  };
}
