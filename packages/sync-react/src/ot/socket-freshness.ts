/**
 * What the solo block-move gate needs to know about the real Convex socket.
 *
 * `navigator.onLine` and the desktop replica status both stay `true` when only the Convex
 * WebSocket drops (a proxy, a sleeping laptop, a server restart), and a Convex client keeps
 * serving its last query results across a reconnect until the first fresh transition arrives. A
 * cached "this doc has no live session" can therefore be stale exactly when someone else just
 * started editing. The gate reads the socket at gesture time and trusts the cached session only
 * after a server round trip that began on the current connection resolved.
 *
 * Structural subset of `ConvexReactClient`, so a test or another client can stand in.
 */
export type SocketConnection = {
  connectionState(): { isWebSocketConnected: boolean; connectionCount: number };
  /** Absent on the narrowed client type some hosts hold; the live object has it. */
  subscribeToConnectionState?(
    cb: (state: { isWebSocketConnected: boolean; connectionCount: number }) => void,
  ): () => void;
};

export type SocketFreshness = {
  /** The socket is open right now (read live, never cached). */
  isConnected(): boolean;
  /** Read it just before a server round trip starts; hand it back to `confirm` when it resolves. */
  mark(): number;
  /**
   * A server round trip that started at `mark` resolved. It counts only if the socket is open and
   * is still the same connection: Convex resolves a mutation after the query results of its
   * timestamp were applied, so every live query is then at least as fresh as that round trip.
   */
  confirm(mark: number): void;
  /** Connected, and a round trip confirmed this very connection: the cached session info is fresh. */
  isFresh(): boolean;
};

export function createSocketFreshness(connection: SocketConnection): SocketFreshness {
  let confirmed: number | null = null;
  const read = () => {
    try {
      return connection.connectionState();
    } catch {
      // An unreadable socket proves nothing: treat it as down.
      return { isWebSocketConnected: false, connectionCount: -1 };
    }
  };
  return {
    isConnected: () => read().isWebSocketConnected,
    mark: () => read().connectionCount,
    confirm(mark) {
      const state = read();
      if (state.isWebSocketConnected && state.connectionCount === mark) confirmed = mark;
    },
    isFresh() {
      const state = read();
      return state.isWebSocketConnected && confirmed === state.connectionCount;
    },
  };
}
