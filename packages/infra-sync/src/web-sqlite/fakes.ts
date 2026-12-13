// Test doubles for the Web Locks API and BroadcastChannel. Shipped through `@rumik/infra-sync/testing`
// so the app's coordinator tests drive the same fakes as this package's.
import type { LockManagerLike } from "../indexed-db-local-store";
import type { BroadcastChannelLike, ChannelFactory } from "./ports";

class FakeChannel implements BroadcastChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  closed = false;
  /** A crashed tab: sends and hears nothing, and does not throw. */
  dropped = false;

  constructor(
    private readonly network: FakeBroadcastNetwork,
    readonly name: string,
    readonly owner: string,
  ) {}

  postMessage(data: unknown): void {
    if (this.dropped) return;
    if (this.closed) throw new Error("The channel is closed");
    this.network.deliver(this, structuredClone(data));
  }

  close(): void {
    this.closed = true;
    this.onmessage = null;
  }
}

/**
 * Same-name channels hear each other but not themselves, asynchronously, as in a browser. Every
 * message is structured-cloned, so a payload a real channel would refuse fails here too.
 */
export class FakeBroadcastNetwork {
  private readonly channels = new Set<FakeChannel>();
  /** Every message posted, in order. */
  readonly log: { channel: string; owner: string; data: unknown }[] = [];

  /** A channel factory for one tab; `owner` names the tab in `log` and in {@link dropOwner}. */
  factoryFor(owner: string): ChannelFactory {
    return (name) => {
      const channel = new FakeChannel(this, name, owner);
      this.channels.add(channel);
      return channel;
    };
  }

  /** Messages of `type` posted on `channel`, oldest first. */
  sent(channel: string, type: string): unknown[] {
    return this.log
      .filter(
        (entry) => entry.channel === channel && (entry.data as { type?: string }).type === type,
      )
      .map((entry) => entry.data);
  }

  /** A crashed tab: its channels neither send nor hear anything more. */
  dropOwner(owner: string): void {
    for (const channel of this.channels) {
      if (channel.owner === owner) {
        channel.dropped = true;
        channel.onmessage = null;
      }
    }
  }

  deliver(from: FakeChannel, data: unknown): void {
    this.log.push({ channel: from.name, owner: from.owner, data });
    for (const channel of this.channels) {
      if (channel === from || channel.name !== from.name || channel.closed || channel.dropped) {
        continue;
      }
      queueMicrotask(() => channel.onmessage?.({ data: structuredClone(data) }));
    }
  }
}

type Waiter = {
  owner: string;
  grant: () => void;
  abandon: (error: Error) => void;
};

type LockState = { holder: { owner: string } | null; queue: Waiter[] };

/**
 * Exclusive, first-in-first-out Web Locks for several owners (tabs, workers). A lock is held until
 * the callback's promise settles, as in a browser; {@link releaseOwner} is a crash or a
 * `worker.terminate()`: the owner's locks are released and its queued requests dropped.
 */
export class FakeLockManager {
  private readonly locks = new Map<string, LockState>();
  /** Every grant, in order: which owner was given which lock. */
  readonly grants: { name: string; owner: string }[] = [];

  forOwner(owner: string): LockManagerLike {
    return {
      request: (name, options, callback) => this.request(owner, name, options, callback),
    };
  }

  holderOf(name: string): string | null {
    return this.locks.get(name)?.holder?.owner ?? null;
  }

  queuedOwners(name: string): string[] {
    return (this.locks.get(name)?.queue ?? []).map((waiter) => waiter.owner);
  }

  releaseOwner(owner: string): void {
    for (const [name, state] of this.locks) {
      for (const waiter of state.queue.filter((queued) => queued.owner === owner)) {
        state.queue = state.queue.filter((queued) => queued !== waiter);
        waiter.abandon(new DOMException("The lock request was dropped", "AbortError"));
      }
      if (state.holder?.owner === owner) {
        state.holder = null;
        this.grantNext(name);
      }
    }
  }

  private state(name: string): LockState {
    let state = this.locks.get(name);
    if (state === undefined) {
      state = { holder: null, queue: [] };
      this.locks.set(name, state);
    }
    return state;
  }

  private request<T>(
    owner: string,
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: object | null) => Promise<T> | T,
  ): Promise<T> {
    const state = this.state(name);
    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const run = (): void => {
        const holder = { owner };
        state.holder = holder;
        this.grants.push({ name, owner });
        const release = (): void => {
          // A crash already released this lock: the settling callback must not release the next one.
          if (state.holder === holder) {
            state.holder = null;
            this.grantNext(name);
          }
        };
        Promise.resolve()
          .then(() => callback({ name }))
          .then(resolve, reject)
          .finally(release);
      };
      if (state.holder === null) {
        run();
        return;
      }
      if (options.ifAvailable === true) {
        Promise.resolve()
          .then(() => callback(null))
          .then(resolve, reject);
        return;
      }
      const waiter: Waiter = { owner, grant: run, abandon: reject };
      state.queue.push(waiter);
      options.signal?.addEventListener("abort", () => {
        if (!state.queue.includes(waiter)) return;
        state.queue = state.queue.filter((queued) => queued !== waiter);
        reject(new DOMException("Aborted", "AbortError"));
      });
    });
  }

  private grantNext(name: string): void {
    const state = this.state(name);
    if (state.holder !== null) return;
    const next = state.queue.shift();
    next?.grant();
  }
}
