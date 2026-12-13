import type { Schema } from "@tiptap/pm/model";
import { getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Step } from "@tiptap/pm/transform";
import { createStepBatcher, DOCS_OT_BATCH, type StepBatcher } from "./step-batcher";

/**
 * Layer 7.0 spike of the OT client: the loop of `@convex-dev/prosemirror-sync`'s Tiptap extension
 * (catch up, send, apply the answer) with the sending behind `createStepBatcher`, and over a
 * `transport` that adds `workspaceId` and `otEpoch` (the component's own hooks cannot). Not
 * `useTiptapSync`: that one submits on every transaction.
 */
export type ClientId = string | number;
export type SubmitResult =
  | { status: "synced" }
  | { status: "needs-rebase"; steps: string[]; clientIds: ClientId[] };

export type OtTransport = {
  submitSteps(args: {
    version: number;
    clientId: ClientId;
    steps: string[];
  }): Promise<SubmitResult>;
  getSteps(version: number): Promise<{ steps: string[]; clientIds: ClientId[]; version: number }>;
  submitSnapshot?(args: { version: number; content: string }): Promise<unknown>;
};

/** What the controller needs of an editor: Tiptap's `editor.state` and `editor.view.dispatch`. */
export type OtHost = { getState(): EditorState; dispatch(tr: Transaction): void };

export type OtSyncStats = { submitCalls: number; getStepsCalls: number; snapshotCalls: number };

export type OtSyncOptions = {
  schema: Schema;
  host: OtHost;
  transport: OtTransport;
  /** `{ quietMs: 0, maxWaitMs: 0 }` reproduces the stock extension: every change is sent at once. */
  batch?: { quietMs: number; maxWaitMs: number };
  /**
   * Minimum gap between two reads of other editors' steps (`getSteps`) that a remote version bump
   * triggers; a flush still catches up first. 0 (default, stock parity) reads on every bump.
   */
  remotePullMs?: number;
  /** Stock parity: a snapshot after 1 s without a sync. */
  snapshotDebounceMs?: number;
  onError?: (error: unknown) => void;
};

const MAX_STEPS_PER_SUBMIT = 1_000;

export type OtSyncController = {
  /** Call after every local transaction that changed the document. */
  localChange(): void;
  /** Call with the value of the `latestVersion` subscription. */
  remoteVersion(version: number | null): void;
  flushNow(): Promise<void>;
  dispose(): void;
  readonly stats: OtSyncStats;
};

export function createOtSyncController(options: OtSyncOptions): OtSyncController {
  const { schema, host, transport } = options;
  const batch = options.batch ?? DOCS_OT_BATCH;
  const stats: OtSyncStats = { submitCalls: 0, getStepsCalls: 0, snapshotCalls: 0 };
  let serverVersion = 0;
  let disposed = false;
  let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  let pulling: Promise<void> | undefined;
  /**
   * The version our own in-flight submit will produce. Convex resolves a mutation after the query
   * results that include it are delivered, so the `latestVersion` subscription reports our own
   * write before `submitSteps` returns; fetching those steps back would be a wasted call.
   */
  let submitTarget = 0;
  let lastPullAt = Number.NEGATIVE_INFINITY;
  let pullTimer: ReturnType<typeof setTimeout> | undefined;

  const parse = (steps: string[]) => steps.map((s) => Step.fromJSON(schema, JSON.parse(s)));
  const receive = (steps: string[], clientIds: ClientId[]) => {
    host.dispatch(receiveTransaction(host.getState(), parse(steps), clientIds));
  };

  const scheduleSnapshot = () => {
    if (transport.submitSnapshot === undefined) return;
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    snapshotTimer = setTimeout(() => {
      snapshotTimer = undefined;
      const state = host.getState();
      if (sendableSteps(state) !== null || disposed) return;
      stats.snapshotCalls += 1;
      void transport
        .submitSnapshot?.({
          version: getVersion(state),
          content: JSON.stringify(state.doc.toJSON()),
        })
        .catch(options.onError);
    }, options.snapshotDebounceMs ?? 1_000);
  };

  /** Fetch and apply the steps between the local version and `serverVersion`. */
  const catchUp = async () => {
    const version = getVersion(host.getState());
    if (serverVersion <= version) return;
    stats.getStepsCalls += 1;
    lastPullAt = Date.now();
    const fetched = await transport.getSteps(version);
    // The local version may have advanced during the await: apply only what is new.
    const skip = getVersion(host.getState()) - version;
    if (skip >= 0 && skip < fetched.steps.length) {
      receive(fetched.steps.slice(skip), fetched.clientIds.slice(skip));
    }
  };

  /**
   * One flush: catch up, then send what is sendable. A rebase answer is retried at once (the steps
   * are stale, not late); after a `synced` answer the steps typed meanwhile wait for the next
   * window, which is the point of batching: looping here would send them one round trip later.
   */
  const sync = async () => {
    await catchUp();
    for (;;) {
      if (disposed) return;
      const sendable = sendableSteps(host.getState());
      if (sendable === null) break;
      const steps = sendable.steps
        .slice(0, MAX_STEPS_PER_SUBMIT)
        .map((s) => JSON.stringify(s.toJSON()));
      stats.submitCalls += 1;
      submitTarget = sendable.version + steps.length;
      let result: SubmitResult;
      try {
        result = await transport.submitSteps({
          version: sendable.version,
          clientId: sendable.clientID,
          steps,
        });
      } finally {
        submitTarget = 0;
      }
      // A concurrent pull may already have applied part of this answer: apply only what is new.
      const skip = Math.max(0, getVersion(host.getState()) - sendable.version);
      if (result.status === "synced") {
        if (skip < steps.length) {
          receive(
            steps.slice(skip),
            steps.slice(skip).map(() => sendable.clientID),
          );
        }
        serverVersion = Math.max(serverVersion, getVersion(host.getState()));
        break;
      }
      if (skip < result.steps.length) {
        receive(result.steps.slice(skip), result.clientIds.slice(skip));
      }
    }
    if (sendableSteps(host.getState()) === null) scheduleSnapshot();
  };

  const batcher: StepBatcher = createStepBatcher({
    quietMs: batch.quietMs,
    maxWaitMs: batch.maxWaitMs,
    flush: sync,
    onError: options.onError,
  });

  return {
    localChange: () => batcher.notify(),
    remoteVersion(version) {
      if (version === null || version <= serverVersion || version <= submitTarget) return;
      serverVersion = version;
      // Applying other editors' steps sends nothing, so it is not batched; `remotePullMs` only
      // spaces the reads out.
      const pull = () => {
        pullTimer = undefined;
        pulling ??= catchUp()
          .catch(options.onError)
          .finally(() => {
            pulling = undefined;
            // A bump that arrived while this read was in flight asked for steps it did not fetch.
            if (!disposed && serverVersion > getVersion(host.getState())) schedulePull();
          });
      };
      const schedulePull = () => {
        const wait = lastPullAt + (options.remotePullMs ?? 0) - Date.now();
        if (wait <= 0) pull();
        else pullTimer ??= setTimeout(pull, wait);
      };
      schedulePull();
    },
    flushNow: () => batcher.flushNow(),
    dispose() {
      disposed = true;
      batcher.cancel();
      if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
      if (pullTimer !== undefined) clearTimeout(pullTimer);
    },
    stats,
  };
}
