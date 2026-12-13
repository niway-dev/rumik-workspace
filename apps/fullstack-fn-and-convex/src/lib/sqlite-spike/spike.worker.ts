// Layer 1 spike only. The worker shell stays tiny on purpose (spec 2.3): it takes the Web Lock
// first and only then dynamically imports `spike-runner`, which pulls in the 900 KB WASM.
import {
  HEARTBEAT_CHANNEL,
  type RunOptions,
  type WorkerEvent,
  type WorkerRequest,
} from "./protocol";

const post = (event: WorkerEvent) => postMessage(event);

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  if (event.data.type === "run") void run(event.data.options);
};

async function run(options: RunOptions): Promise<void> {
  const requestedAt = performance.now();
  try {
    await navigator.locks.request(
      options.lockName,
      { ifAvailable: options.ifAvailable },
      async (lock) => {
        if (!lock) {
          post({ type: "lock-unavailable" });
          return;
        }
        const lockMs = performance.now() - requestedAt;
        post({ type: "lock-acquired", lockMs });
        const { runSpike } = await import("./spike-runner");
        const ok = await runSpike(options, lockMs, post);
        // A failed run must not keep the lock or beat: the page treats it as a fallback.
        if (ok && options.hold) {
          startHeartbeat(options.heartbeatMs);
          // The lock lives as long as this promise: until the page terminates the worker.
          await new Promise<void>(() => {});
        }
      },
    );
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error));
    post({ type: "failed", stage: "lock", name: failure.name, message: failure.message });
  }
}

function startHeartbeat(periodMs: number): void {
  if (periodMs <= 0) return;
  const channel =
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(HEARTBEAT_CHANNEL);
  let n = 0;
  setInterval(() => {
    n += 1;
    const beat: WorkerEvent = { type: "heartbeat", at: Date.now(), n };
    channel?.postMessage(beat);
    post(beat);
  }, periodMs);
}
