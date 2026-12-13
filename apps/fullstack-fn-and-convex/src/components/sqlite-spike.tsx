import { titleWords } from "@rumik/domain/sync";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  HEARTBEAT_CHANNEL,
  type PoolLayout,
  type RunOptions,
  type SimulatedFailure,
  type WorkerEvent,
} from "../lib/sqlite-spike/protocol";

// Layer 1 spike (NIW2-966): the `/dev/sqlite` screen. Every check runs in a Dedicated Worker that
// takes a Web Lock before it loads `@sqlite.org/sqlite-wasm`. Dev only; delete when Layer 3 lands.

const ISSUE_COUNT = 500;
const WORKER_TIMEOUT_MS = 30_000;

type Outcome =
  | { kind: "ready"; event: Extract<WorkerEvent, { type: "ready" }> }
  | { kind: "failed"; event: Extract<WorkerEvent, { type: "failed" }> }
  | { kind: "lock-unavailable" }
  | { kind: "worker-error"; message: string }
  | { kind: "timeout" };

type Running = { worker: Worker; outcome: Promise<Outcome> };

function baseOptions(layout: PoolLayout, overrides: Partial<RunOptions> = {}): RunOptions {
  return {
    layout,
    mode: "auto",
    issueCount: ISSUE_COUNT,
    lockName: `rumik-sqlite-spike:${layout}`,
    ifAvailable: false,
    simulate: null,
    cleanup: false,
    hold: false,
    heartbeatMs: 0,
    ...overrides,
  };
}

async function spawn(options: RunOptions): Promise<Running> {
  // `import.meta.env.SSR` is a build-time constant: the worker and everything it imports leave
  // the `workerd` server bundle. The worker is created from an event handler, never at render.
  if (import.meta.env.SSR) throw new Error("The SQLite spike runs in the browser only");
  const { createSpikeWorker } = await import("../lib/sqlite-spike/create-worker");
  const worker = createSpikeWorker();
  const outcome = new Promise<Outcome>((resolve) => {
    const timer = setTimeout(() => resolve({ kind: "timeout" }), WORKER_TIMEOUT_MS);
    const settle = (value: Outcome) => {
      clearTimeout(timer);
      resolve(value);
    };
    worker.onmessage = (message: MessageEvent<WorkerEvent>) => {
      const event = message.data;
      if (event.type === "ready") settle({ kind: "ready", event });
      else if (event.type === "failed") settle({ kind: "failed", event });
      else if (event.type === "lock-unavailable") settle({ kind: "lock-unavailable" });
    };
    worker.onerror = (event) => {
      event.preventDefault();
      settle({ kind: "worker-error", message: event.message || "worker failed to start" });
    };
    worker.onmessageerror = () =>
      settle({ kind: "worker-error", message: "message could not be cloned" });
  });
  worker.postMessage({ type: "run", options });
  return { worker, outcome };
}

/** Spike stub that shows the fallback activating: an in-memory title scan. Layer 4 wires the real memory store. */
function memoryFallback(count: number): { items: number; hits: number } {
  const titles = Array.from({ length: count }, (_, i) => `Canción de prueba ${i}`);
  const hits = titles.filter((t) => titleWords(t).some((word) => word.startsWith("cancion")));
  return { items: titles.length, hits: hits.length };
}

function describeEnvironment() {
  return {
    userAgent: navigator.userAgent,
    secureContext: window.isSecureContext,
    crossOriginIsolated: window.crossOriginIsolated,
    webLocks: "locks" in navigator,
    broadcastChannel: typeof BroadcastChannel !== "undefined",
    opfs: typeof navigator.storage?.getDirectory === "function",
    worker: typeof Worker !== "undefined",
  };
}

export default function SqliteSpike() {
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [unhandled, setUnhandled] = useState(0);
  const [heartbeat, setHeartbeat] = useState({ beats: 0, maxGapMs: 0, lastAt: 0 });
  const holders = useRef<Worker[]>([]);

  const append = useCallback((label: string, value: unknown) => {
    setLog((previous) => [...previous, `${label}\n${JSON.stringify(value, null, 2)}`]);
  }, []);

  useEffect(() => {
    const onRejection = () => setUnhandled((n) => n + 1);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onRejection);
    append("environment", describeEnvironment());
    const heartbeatChannel =
      typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(HEARTBEAT_CHANNEL);
    if (heartbeatChannel) {
      heartbeatChannel.onmessage = (message: MessageEvent<WorkerEvent>) => {
        if (message.data.type !== "heartbeat") return;
        const { at, n } = message.data;
        // The first beat of a new holder starts a new session: the idle gap before it is not a gap.
        setHeartbeat((previous) => ({
          beats: previous.beats + 1,
          maxGapMs:
            previous.lastAt && n > 1
              ? Math.max(previous.maxGapMs, at - previous.lastAt)
              : previous.maxGapMs,
          lastAt: at,
        }));
      };
    }
    const heldWorkers = holders.current;
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onRejection);
      heartbeatChannel?.close();
      for (const worker of heldWorkers) worker.terminate();
    };
  }, [append]);

  /** Runs one worker to its first terminal event and terminates it, like a closing tab. */
  const runOnce = useCallback(
    async (label: string, options: RunOptions) => {
      const startedAt = performance.now();
      const running = await spawn(options);
      const outcome = await running.outcome;
      running.worker.terminate();
      append(label, { ...outcome, totalMs: Math.round(performance.now() - startedAt) });
      return outcome;
    },
    [append],
  );

  /** What the real app does on any OPFS/WASM/lock failure: keep working in memory, online only. */
  const runWithFallback = useCallback(
    async (label: string, options: RunOptions) => {
      const outcome = await runOnce(label, options);
      if (outcome.kind !== "ready")
        append(`${label} -> fallback active`, memoryFallback(ISSUE_COUNT));
      return outcome;
    },
    [append, runOnce],
  );

  const guarded = (task: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await task();
    } catch (error) {
      append("page error", String(error));
    } finally {
      setBusy(false);
    }
  };

  const lockHandoff = async (layout: PoolLayout) => {
    // Same lock name as every other run on this layout, so the handoff also proves that a held
    // lock keeps the pool directory exclusive.
    const lockName = `rumik-sqlite-spike:${layout}`;
    const holder = await spawn(baseOptions(layout, { lockName, hold: true }));
    const held = await holder.outcome;
    append(`handoff: holder (${layout})`, held.kind === "ready" ? held.event.timings : held);
    if (held.kind !== "ready") {
      holder.worker.terminate();
      return;
    }
    // A second worker that must not wait: the lock is taken.
    const probe = await spawn(baseOptions(layout, { lockName, ifAvailable: true }));
    const probed = await probe.outcome;
    probe.worker.terminate();
    append("handoff: ifAvailable probe", probed);
    // A third worker that queues, then wins when the holder is terminated (a closing tab).
    const waiter = await spawn(baseOptions(layout, { lockName }));
    const raced = await Promise.race([
      waiter.outcome,
      new Promise<"still-waiting">((resolve) => setTimeout(() => resolve("still-waiting"), 750)),
    ]);
    append("handoff: waiter before terminate", raced === "still-waiting" ? raced : raced.kind);
    const terminatedAt = performance.now();
    holder.worker.terminate();
    const won = await waiter.outcome;
    waiter.worker.terminate();
    append(
      "handoff: waiter after terminate",
      won.kind === "ready"
        ? {
            kind: won.kind,
            msFromTerminate: Math.round(performance.now() - terminatedAt),
            installAttempts: won.event.pool.installAttempts,
            timings: won.event.timings,
          }
        : won,
    );
  };

  const holdForHeartbeat = async () => {
    const running = await spawn(
      baseOptions("flat", {
        hold: true,
        heartbeatMs: 2000,
      }),
    );
    for (const previous of holders.current.splice(0)) previous.terminate();
    holders.current.push(running.worker);
    const outcome = await running.outcome;
    if (outcome.kind !== "ready") {
      running.worker.terminate();
      const index = holders.current.indexOf(running.worker);
      if (index >= 0) holders.current.splice(index, 1);
    }
    append(
      "holding lock with a 2 s heartbeat (leave the tab in the background, watch another tab)",
      outcome.kind,
    );
  };

  const button = (label: string, testId: string, task: () => Promise<unknown>) => (
    <button key={testId} data-testid={testId} disabled={busy} onClick={guarded(task)}>
      {label}
    </button>
  );
  const simulate = (kind: SimulatedFailure, layout: PoolLayout = "flat") =>
    runWithFallback(`simulated OPFS failure: ${kind}`, baseOptions(layout, { simulate: kind }));

  return (
    <main style={{ padding: 16, fontFamily: "sans-serif", maxWidth: 960 }}>
      <h1>SQLite WASM spike (NIW2-966, Layer 1)</h1>
      <p>
        Dev only. Each button runs a Dedicated Worker that takes a Web Lock, then loads
        @sqlite.org/sqlite-wasm and opens an opfs-sahpool database. Run a layout, reload the page,
        then press the same button again to prove persistence (the file is reopened, not recreated).
      </p>
      <p data-testid="unhandled">unhandled rejections or errors on this page: {unhandled}</p>
      <p data-testid="heartbeat">
        heartbeat: {heartbeat.beats} beats, max gap {heartbeat.maxGapMs} ms
      </p>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        {button("Run nested", "run-nested", () =>
          runWithFallback("run nested", baseOptions("nested")),
        )}
        {button("Run flat", "run-flat", () => runWithFallback("run flat", baseOptions("flat")))}
        {button("Cleanup test (nested)", "cleanup-nested", () =>
          runWithFallback("cleanup nested", baseOptions("nested", { cleanup: true })),
        )}
        {button("Cleanup test (flat)", "cleanup-flat", () =>
          runWithFallback("cleanup flat", baseOptions("flat", { cleanup: true })),
        )}
        {button("Wipe nested", "wipe-nested", () =>
          runOnce("wipe nested", baseOptions("nested", { mode: "wipe" })),
        )}
        {button("Wipe flat", "wipe-flat", () =>
          runOnce("wipe flat", baseOptions("flat", { mode: "wipe" })),
        )}
        {button("Simulate SecurityError", "sim-security", () => simulate("security-error"))}
        {button("Simulate no OPFS", "sim-missing", () => simulate("missing"))}
        {button("Lock handoff", "handoff", () => lockHandoff("flat"))}
        {button("Hold lock + heartbeat", "hold", holdForHeartbeat)}
        <button
          data-testid="release"
          onClick={() => {
            for (const worker of holders.current.splice(0)) worker.terminate();
            append("released held workers", "ok");
          }}
        >
          Release held lock
        </button>
      </div>
      <pre
        data-testid="log"
        style={{ background: "#111", color: "#ddd", padding: 12, overflow: "auto" }}
      >
        {log.join("\n\n")}
      </pre>
    </main>
  );
}
