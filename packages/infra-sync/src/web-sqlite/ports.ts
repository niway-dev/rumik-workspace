/** The part of `BroadcastChannel` the coordinator uses; tests pass a fake network. */
export type BroadcastChannelLike = {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
};

export type ChannelFactory = (name: string) => BroadcastChannelLike;

/** The part of a Dedicated `Worker` the leader tab uses. */
export type WorkerPortLike = {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  terminate(): void;
};
