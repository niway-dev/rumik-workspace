export type MockR2 = R2Bucket & {
  /** Objects written so far, by key. */
  readonly objects: Map<string, Uint8Array>;
  /** Resolves when every `put` started so far has finished. */
  settled(): Promise<void>;
  /** Holds every `put` until `release()` runs, to prove the webhook ack does not wait for it. */
  hold(): { release(): void };
  failPuts(error: Error): void;
};

/** Minimal in-memory R2: only `put` is used by the Worker. */
export function createMockR2(): MockR2 {
  const objects = new Map<string, Uint8Array>();
  const inflight = new Set<Promise<unknown>>();
  let gate: Promise<void> | null = null;
  let failure: Error | null = null;

  const bucket = {
    objects,
    put: (key: string, value: ArrayBuffer | Uint8Array) => {
      const task = (async () => {
        if (gate !== null) await gate;
        if (failure !== null) throw failure;
        objects.set(
          key,
          new Uint8Array(value instanceof Uint8Array ? value : new Uint8Array(value)),
        );
        return { key } as unknown as R2Object;
      })();
      inflight.add(task);
      const done = () => inflight.delete(task);
      task.then(done, done);
      return task;
    },
    settled: async () => {
      await Promise.allSettled(inflight);
    },
    hold: () => {
      let release!: () => void;
      gate = new Promise<void>((resolve) => {
        release = () => {
          gate = null;
          resolve();
        };
      });
      return { release };
    },
    failPuts: (error: Error) => {
      failure = error;
    },
  };
  return bucket as unknown as MockR2;
}
