import { describe, expect, it } from "vitest";
import { createSocketFreshness, type SocketConnection } from "./socket-freshness";

/** A Convex client stand-in whose socket the test drops and restores. */
function fakeSocket() {
  const state = { isWebSocketConnected: true, connectionCount: 1 };
  const subscribers = new Set<(next: typeof state) => void>();
  const connection: SocketConnection = {
    connectionState: () => ({ ...state }),
    subscribeToConnectionState: (cb) => {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
  };
  const emit = () => subscribers.forEach((cb) => cb({ ...state }));
  return {
    connection,
    drop() {
      state.isWebSocketConnected = false;
      emit();
    },
    reconnect() {
      state.isWebSocketConnected = true;
      state.connectionCount += 1;
      emit();
    },
    /** The socket reads as open again with the same connection count (no new connection started). */
    restore() {
      state.isWebSocketConnected = true;
      emit();
    },
  };
}

describe("createSocketFreshness", () => {
  it("is stale until a round trip confirms the current connection", () => {
    const socket = fakeSocket();
    const freshness = createSocketFreshness(socket.connection);
    expect(freshness.isFresh()).toBe(false);

    freshness.confirm(freshness.mark());
    expect(freshness.isFresh()).toBe(true);
  });

  it("closes the moment the socket drops, whatever the browser says", () => {
    const socket = fakeSocket();
    const freshness = createSocketFreshness(socket.connection);
    freshness.confirm(freshness.mark());

    socket.drop();

    expect(freshness.isConnected()).toBe(false);
    expect(freshness.isFresh()).toBe(false);
  });

  it("stays stale after a reconnect until a round trip started on the new connection resolves", () => {
    const socket = fakeSocket();
    const freshness = createSocketFreshness(socket.connection);
    freshness.confirm(freshness.mark());

    socket.drop();
    const queuedWhileDown = freshness.mark();
    socket.reconnect();

    expect(freshness.isConnected()).toBe(true);
    expect(freshness.isFresh()).toBe(false);

    // A round trip queued before the reconnect says nothing about the new connection.
    freshness.confirm(queuedWhileDown);
    expect(freshness.isFresh()).toBe(false);

    freshness.confirm(freshness.mark());
    expect(freshness.isFresh()).toBe(true);
  });

  it("ignores a confirmation that resolves while the socket is down", () => {
    const socket = fakeSocket();
    const freshness = createSocketFreshness(socket.connection);
    const mark = freshness.mark();
    socket.drop();

    freshness.confirm(mark);
    expect(freshness.isFresh()).toBe(false);

    // The count never changed, so only the "socket is open" guard keeps that confirmation out.
    socket.restore();
    expect(freshness.isFresh()).toBe(false);
  });

  it("treats a socket that cannot be read as down", () => {
    const freshness = createSocketFreshness({
      connectionState: () => {
        throw new Error("closed");
      },
    });
    freshness.confirm(freshness.mark());
    expect(freshness.isConnected()).toBe(false);
    expect(freshness.isFresh()).toBe(false);
  });
});
