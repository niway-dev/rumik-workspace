/**
 * The engine's timed, cancellable work: the COLD body sessions (`openBodySession`) and the retry
 * backoff of a recoverable sync failure.
 *
 * Effect 4 is an implementation detail of this file. Every exported signature is plain TypeScript
 * (promises, callbacks, an unsubscribe function): nothing here may leak an `Effect`, `Layer`,
 * `Scope` or `Fiber` type to `@rumik/application/sync`, `@rumik/domain` or `@rumik/sync-react`.
 * The one exception is {@link ColdRuntimeOptions.managed}, a test seam that only the engine's own
 * module and its tests see (it is not re-exported from `index.ts`).
 *
 * One runtime owns one *session scope*. Every fiber it forks (a body fetch, a freshness race, a
 * grace timer, a retry timer) lives in that scope, so `reset()` (the engine's `stop()`) interrupts
 * all of them at once and opens a fresh scope for the next use. A subscriber still mounted at that
 * moment is not dropped: it is kept paused (nothing is delivered to it) and `resume()` (the
 * engine's `start()`) re-attaches it, so a view survives a stop/start of the engine. Time is Effect's `Clock`, so a
 * test that supplies `TestClock.layer()` moves every 150 ms, 15 s and backoff timer by hand.
 */
import { Effect, Exit, Fiber, Layer, ManagedRuntime, Scope } from "effect";
import type { ManagedRuntime as ManagedRuntimeOf } from "effect/ManagedRuntime";
import { TransportError } from "@rumik/domain/repositories";

export type BodyValue = { rev: number; content: unknown };

/** What a body session delivers: the body (`null`: the issue has none) and whether it may be old. */
export type BodyEvent = { body: BodyValue | null; stale: boolean };

export type OpenBodySessionHandlers = {
  onData: (event: BodyEvent) => void;
  /** Called when no usable body can be delivered; never after the session was closed. */
  onError?: (error: TransportError) => void;
};

/** A stored body as the session sees it. */
export type StoredBody = { body: BodyValue; headRev: number };

/** The answer of one body fetch. `stored` is false when the scope is not held, so it was not kept. */
export type FetchedBody = { body: BodyValue | null; headRev: number; stored: boolean };

/** What a session needs from the engine, as plain promises. */
export type ColdBodySource = {
  /** The stored body (if any) and the server's head for it, from the local replica. */
  read(rootId: string): Promise<{ stored: StoredBody | null; head: number }>;
  /**
   * Asks the server and keeps the answer in the replica when its scope is held. `signal` aborts
   * when the session is interrupted: the underlying request cannot be cancelled, so the source
   * must not write after it aborts.
   */
  fetch(rootId: string, signal: AbortSignal): Promise<FetchedBody>;
  isOnline(): boolean;
};

/** A stale body gets this long to be replaced before it is shown as stale. */
export const FRESHNESS_WINDOW_MS = 150;
/** A session with no subscriber is kept this long, so a reopen reuses it. */
export const SESSION_GRACE_MS = 15_000;

export type ColdRuntimeOptions = {
  /**
   * Test seam: a runtime built over `TestClock.layer()` makes every timer manual. The caller owns
   * it (and disposes it). Without it the runtime uses the real clock.
   */
  managed?: ManagedRuntimeOf<never, never>;
};

export type ColdRuntime = {
  /** Bumps on every `reset()`: work that captured an older value belongs to a stopped session. */
  generation(): number;
  /** Runs `task` once after `delayMs`; returns the cancel. A `reset()` cancels it too. */
  schedule(delayMs: number, task: () => void): () => void;
  /**
   * The body of `rootId` for one subscriber: delivers through `handlers` (see `openBodySession` on
   * the engine for the rules) and returns the close.
   */
  openBodySession(
    source: ColdBodySource,
    rootId: string,
    handlers: OpenBodySessionHandlers,
  ): { close(): void };
  /**
   * Interrupts every fiber, forgets every session and starts a fresh scope: the engine's `stop()`.
   * Subscribers that are still open are kept paused until `close()` or `resume()`.
   */
  reset(): void;
  /** Re-attaches the subscribers a `reset()` paused and still open: the engine's `start()`. */
  resume(): void;
  /** Releases the runtime for good. */
  dispose(): Promise<void>;
};

type FetchOutcome = { ok: true; value: FetchedBody } | { ok: false; error: TransportError };

type Subscriber = {
  source: ColdBodySource;
  rootId: string;
  handlers: OpenBodySessionHandlers;
  open: boolean;
  fiber: Fiber.Fiber<void> | null;
  /** The session it is attached to; `null` while paused by a `reset()`. */
  entry: Entry | null;
};

/** A body kept in memory for the grace window when the replica did not keep it (scope not held). */
type Memo = { body: BodyValue | null; headRev: number; stored: boolean };

type Entry = {
  rootId: string;
  generation: number;
  subscribers: Set<Subscriber>;
  /** The in-flight fetch, shared by every subscriber. */
  fetch: Fiber.Fiber<FetchOutcome> | null;
  memo: Memo | null;
  grace: Fiber.Fiber<void> | null;
};

function toTransportError(error: unknown): TransportError {
  if (error instanceof TransportError) return error;
  return new TransportError("INTERNAL", error instanceof Error ? error.message : String(error));
}

export function createColdRuntime(options: ColdRuntimeOptions = {}): ColdRuntime {
  const managed = options.managed ?? ManagedRuntime.make(Layer.empty);
  let scope = Scope.makeUnsafe();
  let generation = 0;
  const entries = new Map<string, Entry>();
  /** Open subscribers that a `reset()` interrupted: kept until they close or `resume()` runs. */
  const paused = new Set<Subscriber>();

  /** Forks `effect` in the current session scope. */
  function fork<A>(effect: Effect.Effect<A>): Fiber.Fiber<A> {
    return managed.runSync(Effect.forkIn(effect, scope));
  }

  function interrupt(fiber: Fiber.Fiber<unknown, unknown> | null): void {
    if (fiber !== null) void managed.runFork(Fiber.interrupt(fiber));
  }

  /** Runs a handler so that a throwing subscriber breaks neither the fiber nor the others. */
  function deliver(call: () => void): void {
    try {
      call();
    } catch (error) {
      // Surface it as an uncaught error, outside the session machinery.
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  function schedule(delayMs: number, task: () => void): () => void {
    const fiber = fork(Effect.sleep(Math.max(0, delayMs)).pipe(Effect.andThen(Effect.sync(task))));
    return () => interrupt(fiber);
  }

  function reset(): void {
    const closing = scope;
    scope = Scope.makeUnsafe();
    generation += 1;
    for (const entry of entries.values()) {
      for (const subscriber of entry.subscribers) {
        if (!subscriber.open) continue;
        subscriber.fiber = null;
        subscriber.entry = null;
        paused.add(subscriber);
      }
    }
    entries.clear();
    // Closing the scope interrupts every fiber forked in it.
    void managed.runFork(Scope.close(closing, Exit.void));
  }

  // ---- body sessions ------------------------------------------------------------------------

  function release(entry: Entry): void {
    // A reopen that raced the grace timer keeps the session.
    if (entry.subscribers.size > 0) return;
    if (entries.get(entry.rootId) === entry) entries.delete(entry.rootId);
    interrupt(entry.fetch);
    interrupt(entry.grace);
    entry.fetch = null;
    entry.grace = null;
  }

  /** The one in-flight fetch of this root, started when there is none. */
  function ensureFetch(source: ColdBodySource, entry: Entry): Fiber.Fiber<FetchOutcome> {
    if (entry.fetch !== null) return entry.fetch;
    const work = Effect.tryPromise({
      try: (signal) => source.fetch(entry.rootId, signal),
      catch: toTransportError,
    }).pipe(
      Effect.match({
        onFailure: (error): FetchOutcome => ({ ok: false, error }),
        onSuccess: (value): FetchOutcome => ({ ok: true, value }),
      }),
      Effect.tap((outcome) =>
        Effect.sync(() => {
          if (outcome.ok && entries.get(entry.rootId) === entry) {
            const { body, headRev, stored } = outcome.value;
            entry.memo = { body, headRev, stored };
          }
        }),
      ),
    );
    // The fetch belongs to the scope, not to the subscriber that asked: a closed subscriber (or a
    // stale one that gave up waiting) must not cancel it, so a reopen and the late result reuse it.
    const fiber = fork(work);
    entry.fetch = fiber;
    fiber.addObserver(() => {
      if (entry.fetch === fiber) entry.fetch = null;
    });
    return fiber;
  }

  /** What the replica (or, for a scope the replica does not keep, the memo) holds for this root. */
  async function load(source: ColdBodySource, entry: Entry) {
    const { stored, head } = await source.read(entry.rootId);
    if (stored !== null) return { cached: stored.body, localHead: stored.headRev, head };
    const { memo } = entry;
    // A memo the replica kept is gone from it: it was forgotten (a save dropped it), so fetch again.
    if (memo !== null && memo.stored) entry.memo = null;
    if (memo !== null && !memo.stored) return { cached: memo.body, localHead: memo.headRev, head };
    return { cached: null, localHead: 0, head };
  }

  function subscriberEffect(
    source: ColdBodySource,
    entry: Entry,
    subscriber: Subscriber,
  ): Effect.Effect<void> {
    const live = () => subscriber.open && entry.generation === generation;
    const emit = (event: BodyEvent) =>
      Effect.sync(() => {
        if (live()) deliver(() => subscriber.handlers.onData(event));
      });
    const fail = (error: TransportError) =>
      Effect.sync(() => {
        if (live()) deliver(() => subscriber.handlers.onError?.(error));
      });
    /** The outcome of a fetch nobody had cached anything for. */
    const settle = (outcome: FetchOutcome, head: number): Effect.Effect<void> => {
      if (outcome.ok) return emit({ body: outcome.value.body, stale: false });
      // A known body that was never stored is not an empty one: an editor must not start from an
      // empty document that a save would then write over the real one.
      if (outcome.error.code === "OFFLINE" && head === 0) return emit({ body: null, stale: false });
      return fail(outcome.error);
    };

    return Effect.gen(function* () {
      // A replica read that rejects is a failure of this session, never a defect of its fiber.
      const loaded = yield* Effect.tryPromise({
        try: () => load(source, entry),
        catch: toTransportError,
      }).pipe(
        Effect.match({
          onFailure: (error) => ({ ok: false as const, error }),
          onSuccess: (value) => ({ ok: true as const, value }),
        }),
      );
      if (!live()) return;
      if (!loaded.ok) {
        yield* fail(loaded.error);
        return;
      }
      const { cached, localHead, head } = loaded.value;

      if (cached !== null && localHead >= head) {
        yield* emit({ body: cached, stale: false });
        return;
      }
      if (!source.isOnline()) {
        if (cached !== null) yield* emit({ body: cached, stale: true });
        else
          yield* settle(
            { ok: false, error: new TransportError("OFFLINE", "You are offline") },
            head,
          );
        return;
      }

      const fetching = ensureFetch(source, entry);
      if (cached === null) {
        yield* settle(yield* Fiber.join(fetching), head);
        return;
      }

      // A stale body is on hand: give the fetch the freshness window. Joining a fiber is only
      // waiting for it, so when the timeout wins the fetch keeps running.
      const early = yield* Fiber.join(fetching).pipe(Effect.timeoutOption(FRESHNESS_WINDOW_MS));
      if (early._tag === "Some") {
        if (early.value.ok) yield* emit({ body: early.value.value.body, stale: false });
        // A failed fetch leaves the stale body standing; OFFLINE is not an error to report.
        else if (early.value.error.code === "OFFLINE") yield* emit({ body: cached, stale: true });
        else {
          yield* emit({ body: cached, stale: true });
          yield* fail(early.value.error);
        }
        return;
      }
      yield* emit({ body: cached, stale: true });
      const late = yield* Fiber.join(fetching);
      if (late.ok) yield* emit({ body: late.value.body, stale: false });
      else if (late.error.code !== "OFFLINE") yield* fail(late.error);
    });
  }

  /** Attaches an open subscriber to the session of its root (made when there is none) and runs it. */
  function attach(subscriber: Subscriber): void {
    const { rootId } = subscriber;
    let entry = entries.get(rootId);
    if (entry === undefined) {
      entry = {
        rootId,
        generation,
        subscribers: new Set(),
        fetch: null,
        memo: null,
        grace: null,
      };
      entries.set(rootId, entry);
    }
    // A reopen inside the grace window keeps the session (and its fetch) instead of tearing it down.
    interrupt(entry.grace);
    entry.grace = null;
    entry.subscribers.add(subscriber);
    subscriber.entry = entry;
    subscriber.fiber = fork(subscriberEffect(subscriber.source, entry, subscriber));
  }

  function resume(): void {
    const waiting = [...paused];
    paused.clear();
    for (const subscriber of waiting) if (subscriber.open) attach(subscriber);
  }

  function openBodySession(
    source: ColdBodySource,
    rootId: string,
    handlers: OpenBodySessionHandlers,
  ): { close(): void } {
    const subscriber: Subscriber = {
      source,
      rootId,
      handlers,
      open: true,
      fiber: null,
      entry: null,
    };
    attach(subscriber);

    return {
      close() {
        if (!subscriber.open) return;
        subscriber.open = false;
        interrupt(subscriber.fiber);
        subscriber.fiber = null;
        // Closed while paused: it is attached to no session, so there is nothing else to release.
        if (paused.delete(subscriber)) return;
        const session = subscriber.entry;
        subscriber.entry = null;
        if (session === null) return;
        session.subscribers.delete(subscriber);
        if (session.subscribers.size > 0 || session.grace !== null) return;
        const grace = fork(
          Effect.sleep(SESSION_GRACE_MS).pipe(Effect.andThen(Effect.sync(() => release(session)))),
        );
        session.grace = grace;
      },
    };
  }

  return {
    generation: () => generation,
    schedule,
    openBodySession,
    reset,
    resume,
    dispose: async () => {
      reset();
      paused.clear();
      if (options.managed === undefined) await managed.dispose();
    },
  };
}
