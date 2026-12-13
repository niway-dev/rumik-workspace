/**
 * Layer 7.0 spike: the step batching the spec fixes for the OT client, a trailing debounce with a
 * `maxWait`. Every local change calls `notify()`; `flush` runs once `quietMs` pass with no further
 * change, or `maxWaitMs` after the first unflushed change, whichever comes first (a typist faster
 * than `quietMs` is therefore flushed at `maxWaitMs`). A flush never overlaps another: a change that
 * arrives while one is in flight starts a fresh window when it ends.
 */
export const DOCS_OT_BATCH = { quietMs: 400, maxWaitMs: 1_000 } as const;

export type StepBatcherOptions = {
  quietMs: number;
  maxWaitMs: number;
  flush: () => Promise<void>;
  onError?: (error: unknown) => void;
};

export type StepBatcher = {
  notify(): void;
  /** Blur, unmount, `beforeunload`: flush now, and resolve once nothing is pending or in flight. */
  flushNow(): Promise<void>;
  cancel(): void;
  readonly pending: boolean;
};

export function createStepBatcher(options: StepBatcherOptions): StepBatcher {
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let maxTimer: ReturnType<typeof setTimeout> | undefined;
  let dirty = false;
  let inFlight: Promise<void> | undefined;

  const clearTimers = () => {
    if (quietTimer !== undefined) clearTimeout(quietTimer);
    if (maxTimer !== undefined) clearTimeout(maxTimer);
    quietTimer = undefined;
    maxTimer = undefined;
  };

  const run = (): Promise<void> => {
    clearTimers();
    if (inFlight !== undefined) return inFlight; // the in-flight run restarts the window when it ends
    if (!dirty) return Promise.resolve();
    dirty = false;
    inFlight = options
      .flush()
      .catch((error: unknown) => options.onError?.(error))
      .finally(() => {
        inFlight = undefined;
        if (dirty) arm();
      });
    return inFlight;
  };

  const arm = () => {
    if (quietTimer !== undefined) clearTimeout(quietTimer);
    quietTimer = setTimeout(() => void run(), options.quietMs);
    maxTimer ??= setTimeout(() => void run(), options.maxWaitMs);
  };

  return {
    notify() {
      dirty = true;
      if (inFlight === undefined) arm();
    },
    async flushNow() {
      while (dirty || inFlight !== undefined) {
        await run();
      }
    },
    cancel() {
      clearTimers();
      dirty = false;
    },
    get pending() {
      return dirty || inFlight !== undefined;
    },
  };
}
