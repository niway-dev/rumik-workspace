import type { Node, Schema } from "@tiptap/pm/model";
import { getVersion, receiveTransaction, sendableSteps } from "prosemirror-collab";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Step, Transform } from "@tiptap/pm/transform";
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

/**
 * The unsent steps can never be sent: one is over the server's step cap, or the server refused the
 * submit as invalid. The controller stops syncing for good, both ways: the text stays in the editor,
 * and nobody else's step may rebase it away. Steps the server still accepts from a submit already
 * under way are confirmed as usual.
 */
export type OtTerminalFailure = { kind: "step-too-large" } | { kind: "rejected"; error: unknown };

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
  /** Called once, instead of `onError`. Left out, the failure goes to `onError`. */
  onTerminal?: (failure: OtTerminalFailure) => void;
  /**
   * The server's document at the version the collab plugin started at. With it, the controller keeps
   * that document up to date with every step the server accepted (others' and our own, which change
   * no editor content and so fire no editor update) and reports it to `onConfirmed`.
   */
  confirmedDoc?: Node;
  onConfirmed?: (doc: Node) => void;
};

// The server's bounds on one submit (`docOt.ts` in `@rumik/convex-api`), in UTF-8 bytes. Past any of
// them it refuses the submit for ever.
const MAX_STEP_BYTES = 65_536;
const MAX_SUBMIT_BYTES = 262_144;
const MAX_STEPS_PER_SUBMIT = 1_000;
const RETRY_MS = 1_000;

const errorCode = (error: unknown): string | undefined =>
  (error as { data?: { code?: string } } | null)?.data?.code;

/** A refusal that sending the same steps again cannot change. */
function isTerminal(error: unknown): boolean {
  const code = errorCode(error);
  return code === "VALIDATION" || code === "FORBIDDEN" || code === "NOT_FOUND";
}

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).byteLength;

/** The steps of one submit, within both batch caps. No step may be over its own cap. */
function takeSteps(all: readonly { toJSON(): unknown }[]): string[] {
  const steps: string[] = [];
  let total = 0;
  for (const step of all.slice(0, MAX_STEPS_PER_SUBMIT)) {
    const text = JSON.stringify(step.toJSON());
    const size = byteLength(text);
    if (total + size > MAX_SUBMIT_BYTES) break;
    steps.push(text);
    total += size;
  }
  return steps;
}

export type OtSyncController = {
  /** Call after every local transaction that changed the document. */
  localChange(): void;
  /** Call with the value of the `latestVersion` subscription. */
  remoteVersion(version: number | null): void;
  flushNow(): Promise<void>;
  /**
   * Starts no more sends or reads and resolves once the answer of an in-flight submit has been
   * applied, so `onConfirmed` has said everything the server took. Call before `dispose` when the
   * document goes on to another session; this never resolves before the server answers.
   */
  settle(): Promise<void>;
  dispose(): void;
  readonly stats: OtSyncStats;
};

export function createOtSyncController(options: OtSyncOptions): OtSyncController {
  const { schema, host, transport } = options;
  const batch = options.batch ?? DOCS_OT_BATCH;
  const stats: OtSyncStats = { submitCalls: 0, getStepsCalls: 0, snapshotCalls: 0 };
  let serverVersion = 0;
  let disposed = false;
  /** Latched by `latch`: nothing is submitted or read any more. */
  let terminal = false;
  /** Set by `settle`: only the in-flight submit's answer is still of interest. */
  let settling = false;
  let confirmed = options.confirmedDoc;
  let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
  let pulling: Promise<void> | undefined;
  /**
   * The version our own in-flight submit will produce. Convex resolves a mutation after the query
   * results that include it are delivered, so the `latestVersion` subscription reports our own
   * write before `submitSteps` returns; fetching those steps back would be a wasted call.
   */
  let submitTarget = 0;
  /** A read held back because a submit was unanswered: it runs once the answer is in. */
  let pullDeferred = false;
  /** Unsent steps already measured: `localChange` runs on every keystroke. */
  const measured = new WeakSet<object>();
  let lastPullAt = Number.NEGATIVE_INFINITY;
  let pullTimer: ReturnType<typeof setTimeout> | undefined;

  const parse = (steps: string[]) => steps.map((s) => Step.fromJSON(schema, JSON.parse(s)));
  /** The only place steps the server holds enter the editor, so each is confirmed exactly once. */
  const receive = (steps: string[], clientIds: ClientId[]) => {
    const parsed = parse(steps);
    let next: Node | undefined;
    if (confirmed !== undefined) {
      const transform = new Transform(confirmed);
      for (const step of parsed) transform.step(step);
      next = transform.doc;
    }
    host.dispatch(receiveTransaction(host.getState(), parsed, clientIds));
    if (next !== undefined) {
      confirmed = next;
      options.onConfirmed?.(next);
    }
  };

  const clearTimers = () => {
    if (snapshotTimer !== undefined) clearTimeout(snapshotTimer);
    if (pullTimer !== undefined) clearTimeout(pullTimer);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    snapshotTimer = undefined;
    pullTimer = undefined;
    retryTimer = undefined;
  };

  const latch = (failure: OtTerminalFailure) => {
    if (terminal) return;
    terminal = true;
    clearTimers();
    if (options.onTerminal !== undefined) options.onTerminal(failure);
    else options.onError?.(failure.kind === "rejected" ? failure.error : failure);
  };

  /**
   * Latches when an unsent step is over the step cap. Asked the moment the step is made, not at the
   * next send: another editor's step applied meanwhile could rebase the text away.
   */
  const refuseOversized = (steps: readonly { toJSON(): unknown }[]): boolean => {
    for (const step of steps) {
      if (measured.has(step)) continue;
      if (byteLength(JSON.stringify(step.toJSON())) > MAX_STEP_BYTES) {
        latch({ kind: "step-too-large" });
        return true;
      }
      measured.add(step);
    }
    return false;
  };

  /**
   * True while a submit is unanswered. It may be refused, and then the text in the editor is the
   * draft: no other editor's step may rebase it before the answer is known.
   */
  const holdPull = () => {
    if (submitTarget === 0) return false;
    pullDeferred = true;
    return true;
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
        // A snapshot is a compaction: a failed one costs nothing, the next sync tries again.
        .catch(() => {});
    }, options.snapshotDebounceMs ?? 1_000);
  };

  /** Fetch and apply the steps between the local version and `serverVersion`. */
  const catchUp = async () => {
    const version = getVersion(host.getState());
    if (terminal || serverVersion <= version || holdPull()) return;
    stats.getStepsCalls += 1;
    lastPullAt = Date.now();
    const fetched = await transport.getSteps(version);
    // A refusal latched, or a submit sent, while this read was in flight: keep its steps out.
    if (disposed || terminal || holdPull()) return;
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
      if (disposed || terminal || settling) return;
      const sendable = sendableSteps(host.getState());
      if (sendable === null) break;
      if (refuseOversized(sendable.steps)) return;
      const steps = takeSteps(sendable.steps);
      stats.submitCalls += 1;
      submitTarget = sendable.version + steps.length;
      let result: SubmitResult;
      try {
        result = await transport.submitSteps({
          version: sendable.version,
          clientId: sendable.clientID,
          steps,
        });
      } catch (error) {
        // Sending the same steps again cannot change this answer, and neither can later typing.
        if (disposed || errorCode(error) !== "VALIDATION") throw error;
        latch({ kind: "rejected", error });
        return;
      } finally {
        submitTarget = 0;
      }
      if (disposed) return;
      // Latched while this was unanswered: our own accepted steps still move the confirmed document
      // (they change no text), and nobody else's may enter.
      if (terminal && result.status !== "synced") return;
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
        // Steps past the per-call cap are still unsent and nothing else would wake the batcher.
        if (sendable.steps.length > steps.length && !settling && !terminal) batcher.notify();
        break;
      }
      if (skip < result.steps.length) {
        receive(result.steps.slice(skip), result.clientIds.slice(skip));
      }
    }
    if (sendableSteps(host.getState()) === null) scheduleSnapshot();
  };

  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const batcher: StepBatcher = createStepBatcher({
    quietMs: batch.quietMs,
    maxWaitMs: batch.maxWaitMs,
    flush: async () => {
      try {
        await sync();
      } catch (error) {
        // The unsent steps stay in the collab state; without this nothing would send them until the
        // next keystroke. One retry per second, never a tight loop, and none for a refusal.
        if (!disposed && !settling && !terminal && retryTimer === undefined && !isTerminal(error)) {
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            batcher.notify();
          }, RETRY_MS);
        }
        throw error;
      } finally {
        if (pullDeferred) {
          pullDeferred = false;
          if (!disposed && !terminal && !settling) schedulePull();
        }
      }
    },
    onError: options.onError,
  });

  const pull = () => {
    pullTimer = undefined;
    pulling ??= catchUp()
      .then(
        () => true,
        (error: unknown) => {
          options.onError?.(error);
          return false;
        },
      )
      .then((ok) => {
        pulling = undefined;
        // A bump that arrived while this read was in flight asked for steps it did not fetch.
        // After a failed read, wait before asking again.
        if (disposed || terminal || settling) return;
        if (serverVersion <= getVersion(host.getState())) return;
        // Still behind with a submit unanswered: the flush resumes the read once it is answered.
        if (holdPull()) return;
        if (ok) schedulePull();
        else pullTimer ??= setTimeout(pull, RETRY_MS);
      });
  };
  const schedulePull = () => {
    const wait = lastPullAt + (options.remotePullMs ?? 0) - Date.now();
    if (wait <= 0) pull();
    else pullTimer ??= setTimeout(pull, wait);
  };

  return {
    localChange() {
      if (terminal || settling) return;
      // A transaction that applied other editors' steps has nothing to send; the editor's update
      // event fires for it too, and syncing then would make every reader submit a snapshot.
      const sendable = sendableSteps(host.getState());
      if (sendable !== null && !refuseOversized(sendable.steps)) batcher.notify();
    },
    remoteVersion(version) {
      if (terminal || settling || version === null) return;
      if (version <= serverVersion || version <= submitTarget) return;
      serverVersion = version;
      // Applying other editors' steps sends nothing, so it is not batched; `remotePullMs` only
      // spaces the reads out.
      schedulePull();
    },
    flushNow: () => batcher.flushNow(),
    settle() {
      settling = true;
      clearTimers();
      // Forgets what waits to be sent; `flushNow` then only waits for the send under way.
      batcher.cancel();
      return batcher.flushNow();
    },
    dispose() {
      disposed = true;
      batcher.cancel();
      clearTimers();
    },
    stats,
  };
}
