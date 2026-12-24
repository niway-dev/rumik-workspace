import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocCollabApi, DocPresence } from "./doc-collab-api";
import type { CollabEditorPort, DocCollabSession } from "./doc-collab-session";
import { DOCS_HEARTBEAT_MS, useDocCollab } from "./use-doc-collab";

const attach = vi.hoisted(() => vi.fn());
vi.mock("./doc-collab-session", () => ({ attachDocCollab: attach }));

function fakeApi() {
  let publish: (presence: DocPresence | undefined) => void = () => {};
  const api = {
    heartbeat: vi.fn(async (_sessionId: string) => ({ sessionToken: "tok" })),
    leave: vi.fn(async (_token: string) => null),
    watchPresence: vi.fn((onValue: (presence: DocPresence | undefined) => void) => {
      publish = onValue;
      return () => {};
    }),
  } as unknown as DocCollabApi;
  return { api, publish: (presence: DocPresence | undefined) => act(() => publish(presence)) };
}

const port = {} as CollabEditorPort;
const session = (): DocCollabSession => ({
  flush: vi.fn(async () => "clean" as const),
  hasUnsynced: () => false,
  observeEpoch: vi.fn(),
  detach: vi.fn(),
});
const options = (api: DocCollabApi, over: Partial<Parameters<typeof useDocCollab>[0]> = {}) => ({
  api,
  port,
  enabled: true,
  otSessionEpoch: undefined,
  otSessionKnown: true,
  onDiverged: vi.fn(),
  onFailure: vi.fn(),
  ...over,
});

beforeEach(() => {
  attach.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("useDocCollab", () => {
  it("heartbeats with a stable session id, every 30 s, and leaves on unmount", async () => {
    vi.useFakeTimers();
    const { api } = fakeApi();
    const { unmount } = renderHook(() => useDocCollab(options(api)));
    await act(async () => {});
    expect(api.heartbeat).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(DOCS_HEARTBEAT_MS));
    expect(api.heartbeat).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(api.heartbeat).mock.calls;
    expect(calls[0]?.[0]).toBe(calls[1]?.[0]);
    expect(calls[0]?.[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    unmount();
    expect(api.leave).toHaveBeenCalledWith("tok");
  });

  it("does nothing without an editor, offline, or read-only", async () => {
    const { api } = fakeApi();
    renderHook(() => useDocCollab(options(api, { enabled: false })));
    renderHook(() => useDocCollab(options(api, { port: null })));
    await act(async () => {});
    expect(api.heartbeat).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it("stays solo with one session and attaches to OT when a second editor joins", async () => {
    const { api, publish } = fakeApi();
    attach.mockResolvedValue(session());
    const { result } = renderHook(() => useDocCollab(options(api)));
    await publish({ sessions: 1, members: ["m1"] });
    expect(attach).not.toHaveBeenCalled();
    expect(result.current.active).toBe(false);
    await publish({ sessions: 2, members: ["m1"] });
    await waitFor(() => expect(result.current.active).toBe(true));
    expect(attach).toHaveBeenCalledTimes(1);
  });

  it("attaches at once when the server already has a live session, and detaches on unmount", async () => {
    const { api } = fakeApi();
    const live = session();
    attach.mockResolvedValue(live);
    const { result, unmount } = renderHook(() => useDocCollab(options(api, { otSessionEpoch: 3 })));
    await waitFor(() => expect(result.current.active).toBe(true));
    unmount();
    await waitFor(() => expect(live.detach).toHaveBeenCalled());
    expect(live.flush).toHaveBeenCalled();
  });

  it("stays active while unsent steps get their window, and goes solo only once the plugin is detached", async () => {
    const { api } = fakeApi();
    let finishFlush: (result: "saved") => void = () => {};
    const live = session();
    live.flush = vi.fn(
      () =>
        new Promise<"saved">((resolve) => {
          finishFlush = resolve;
        }),
    );
    attach.mockResolvedValue(live);
    const { result, rerender } = renderHook(
      ({ enabled }) => useDocCollab(options(api, { otSessionEpoch: 3, enabled })),
      { initialProps: { enabled: true } },
    );
    await waitFor(() => expect(result.current.active).toBe(true));
    // The device goes offline: the doc is no longer collaborative, but the plugin is still mounted.
    rerender({ enabled: false });
    await act(async () => {});
    expect(live.flush).toHaveBeenCalled();
    expect(live.detach).not.toHaveBeenCalled();
    expect(result.current.active).toBe(true);
    await act(async () => finishFlush("saved"));
    await waitFor(() => expect(result.current.active).toBe(false));
    expect(live.detach).toHaveBeenCalledTimes(1);
  });

  it("only shows presence when live editing is off, whoever else is in the doc", async () => {
    const { api, publish } = fakeApi();
    const { result } = renderHook(() =>
      useDocCollab(options(api, { liveEditing: false, otSessionEpoch: 3 })),
    );
    await publish({ sessions: 2, members: ["m1", "m2"] });
    expect(api.heartbeat).toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(result.current.presence?.sessions).toBe(2);
    expect(result.current.active).toBe(false);
  });

  it("detaches when live editing is switched off under an attached session", async () => {
    const { api } = fakeApi();
    const live = session();
    attach.mockResolvedValue(live);
    const { result, rerender } = renderHook(
      ({ liveEditing }) => useDocCollab(options(api, { otSessionEpoch: 3, liveEditing })),
      { initialProps: { liveEditing: true } },
    );
    await waitFor(() => expect(result.current.active).toBe(true));
    rerender({ liveEditing: false });
    await waitFor(() => expect(live.detach).toHaveBeenCalled());
    expect(result.current.active).toBe(false);
  });

  it("reports a failed attach", async () => {
    const { api } = fakeApi();
    attach.mockRejectedValue(new Error("boom"));
    const onFailure = vi.fn();
    renderHook(() => useDocCollab(options(api, { otSessionEpoch: 1, onFailure })));
    await waitFor(() => expect(onFailure).toHaveBeenCalled());
  });

  describe("session recovery", () => {
    it("tells the attached session each new epoch, without attaching again", async () => {
      const { api } = fakeApi();
      const live = session();
      attach.mockResolvedValue(live);
      const { result, rerender } = renderHook(
        ({ epoch }) => useDocCollab(options(api, { otSessionEpoch: epoch })),
        { initialProps: { epoch: 1 } },
      );
      await waitFor(() => expect(result.current.active).toBe(true));
      rerender({ epoch: 2 });
      expect(live.observeEpoch).toHaveBeenLastCalledWith(2);
      expect(attach).toHaveBeenCalledTimes(1);
      expect(live.detach).not.toHaveBeenCalled();
    });

    it("tells a session that attaches late the epoch the doc moved to meanwhile", async () => {
      const { api } = fakeApi();
      const live = session();
      let resolve: (value: DocCollabSession) => void = () => {};
      attach.mockReturnValue(
        new Promise<DocCollabSession>((done) => {
          resolve = done;
        }),
      );
      const { rerender } = renderHook(
        ({ epoch }) => useDocCollab(options(api, { otSessionEpoch: epoch })),
        { initialProps: { epoch: 1 } },
      );
      await act(async () => {});
      rerender({ epoch: 2 });
      expect(live.observeEpoch).not.toHaveBeenCalled();
      await act(async () => resolve(live));
      expect(live.observeEpoch).toHaveBeenLastCalledWith(2);
    });

    it("logs a failing presence watch once, without saying collaboration stopped", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let fail: (error: unknown) => void = () => {};
      const { api } = fakeApi();
      vi.mocked(api.watchPresence).mockImplementation((_onValue, onError) => {
        fail = onError;
        return () => {};
      });
      const onFailure = vi.fn();
      renderHook(() => useDocCollab(options(api, { onFailure })));
      const error = new Error("presence");
      act(() => fail(error));
      act(() => fail(error));
      expect(onFailure).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.any(String), error);
      warn.mockRestore();
    });
  });

  describe("canMoveSolo", () => {
    const deferred = <T,>() => {
      let resolve: (value: T) => void = () => {};
      let reject: (error: unknown) => void = () => {};
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    type Props = Partial<Parameters<typeof useDocCollab>[0]>;
    const mount = (api: DocCollabApi, initial: Props = {}) =>
      renderHook((over: Props) => useDocCollab(options(api, over)), { initialProps: initial });

    it("opens for an enabled editor whose server session knowledge says there is none", async () => {
      const { api, publish } = fakeApi();
      const { result } = mount(api);
      expect(result.current.canMoveSolo()).toBe(true);
      await publish({ sessions: 1, members: ["m1"] });
      expect(result.current.canMoveSolo()).toBe(true);
      expect(attach).not.toHaveBeenCalled();
    });

    it("keeps one stable callback that reads the latest state", () => {
      const { api } = fakeApi();
      const { result, rerender } = mount(api);
      const first = result.current.canMoveSolo;
      rerender({ enabled: false });
      expect(result.current.canMoveSolo).toBe(first);
      expect(first()).toBe(false);
      rerender({ enabled: true });
      expect(first()).toBe(true);
    });

    it("stays closed until the server's session knowledge is initialized", () => {
      const { api } = fakeApi();
      const { result, rerender } = mount(api, { otSessionKnown: undefined });
      expect(result.current.canMoveSolo()).toBe(false);
      rerender({ otSessionKnown: false });
      expect(result.current.canMoveSolo()).toBe(false);
      rerender({ otSessionKnown: true });
      expect(result.current.canMoveSolo()).toBe(true);
    });

    it("closes for a live server session, even before the attach starts", async () => {
      const { api } = fakeApi();
      const gate = deferred<DocCollabSession>();
      attach.mockReturnValue(gate.promise);
      const { result, rerender } = mount(api);
      expect(result.current.canMoveSolo()).toBe(true);
      rerender({ otSessionEpoch: 4 });
      expect(result.current.canMoveSolo()).toBe(false);
    });

    it.each([
      ["offline, read-only or archived (enabled is false)", { enabled: false }],
      ["no editor yet", { port: null }],
      ["no doc open", { api: null }],
    ])("is closed with %s", (_name, over) => {
      const { api } = fakeApi();
      const { result } = mount(api, { api: (over as Props).api === null ? null : api, ...over });
      expect(result.current.canMoveSolo()).toBe(false);
    });

    it("closes the moment the room holds a second session, without waiting for the attach", async () => {
      const { api, publish } = fakeApi();
      const gate = deferred<DocCollabSession>();
      attach.mockReturnValue(gate.promise);
      const { result } = mount(api);
      await publish({ sessions: 2, members: ["m1"] });
      expect(result.current.canMoveSolo()).toBe(false);
      await act(async () => gate.resolve(session()));
      expect(result.current.canMoveSolo()).toBe(false);
    });

    it("does not open when the room is empty of OT but the doc state is unknown", async () => {
      const { api, publish } = fakeApi();
      const { result } = mount(api, { otSessionKnown: false });
      await publish({ sessions: 1, members: ["m1"] });
      expect(result.current.canMoveSolo()).toBe(false);
    });

    it("stays closed through a pending attach, the live session, the leave and a late result", async () => {
      const { api } = fakeApi();
      const pending = deferred<DocCollabSession>();
      attach.mockReturnValue(pending.promise);
      const flushing = deferred<"saved">();
      const live = session();
      live.flush = vi.fn(() => flushing.promise);
      const { result, rerender } = mount(api, { otSessionEpoch: 3 });
      await act(async () => {});
      expect(attach).toHaveBeenCalledTimes(1);
      expect(result.current.active).toBe(false);
      expect(result.current.canMoveSolo()).toBe(false); // attach requested, not resolved
      // The server session ends while the attach is still starting: the plugin has not mounted yet.
      rerender({ otSessionEpoch: undefined });
      expect(result.current.canMoveSolo()).toBe(false);
      await act(async () => pending.resolve(live)); // the late result is left at once...
      await waitFor(() => expect(live.flush).toHaveBeenCalled());
      expect(live.detach).not.toHaveBeenCalled(); // ...but its plugin is mounted until it flushes
      expect(result.current.active).toBe(false);
      expect(result.current.canMoveSolo()).toBe(false);
      await act(async () => flushing.resolve("saved"));
      await waitFor(() => expect(live.detach).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));
      expect(result.current.active).toBe(false);
    });

    it("stays closed while attached and while the plugin is leaving, then reopens", async () => {
      const { api } = fakeApi();
      const flushing = deferred<"saved">();
      const live = session();
      live.flush = vi.fn(() => flushing.promise);
      attach.mockResolvedValue(live);
      const { result, rerender } = mount(api, { otSessionEpoch: 3 });
      await waitFor(() => expect(result.current.active).toBe(true));
      expect(result.current.canMoveSolo()).toBe(false);
      // The session ended on the server, and the device is back online: still mounted, still closed.
      rerender({ otSessionEpoch: undefined });
      await act(async () => {});
      expect(live.detach).not.toHaveBeenCalled();
      expect(result.current.canMoveSolo()).toBe(false);
      await act(async () => flushing.resolve("saved"));
      await waitFor(() => expect(result.current.active).toBe(false));
      expect(live.detach).toHaveBeenCalledTimes(1);
      expect(result.current.canMoveSolo()).toBe(true);
    });

    it("waits for a leave that is no longer the active one when the editor flips back and forth", async () => {
      const { api } = fakeApi();
      const flushing = deferred<"saved">();
      const first = session();
      first.flush = vi.fn(() => flushing.promise);
      attach.mockResolvedValueOnce(first).mockResolvedValue(session());
      const { result, rerender } = mount(api, { otSessionEpoch: 3 });
      await waitFor(() => expect(result.current.active).toBe(true));
      rerender({ otSessionEpoch: undefined }); // leave starts, stuck on the flush
      await act(async () => {});
      rerender({ otSessionEpoch: 5 }); // a new epoch wants a new attach behind the leave
      await act(async () => {});
      expect(result.current.canMoveSolo()).toBe(false);
      rerender({ otSessionEpoch: undefined });
      await act(async () => {});
      expect(result.current.canMoveSolo()).toBe(false);
      await act(async () => flushing.resolve("saved"));
      await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));
      expect(result.current.active).toBe(false);
    });

    it("latches a failed attach and clears it on a new editor or a successful attach", async () => {
      const { api } = fakeApi();
      attach.mockRejectedValueOnce(new Error("boom"));
      const onFailure = vi.fn();
      const { result, rerender } = mount(api, { otSessionEpoch: 1, onFailure });
      await waitFor(() => expect(onFailure).toHaveBeenCalled());
      rerender({ otSessionEpoch: undefined, onFailure });
      await act(async () => {});
      expect(result.current.canMoveSolo()).toBe(false); // the server may have entered OT
      rerender({ otSessionEpoch: undefined, onFailure, port: { notifyChanged() {} } as never });
      await act(async () => {});
      expect(result.current.canMoveSolo()).toBe(true);
    });

    it("latches a failure reported by a live session", async () => {
      const { api } = fakeApi();
      const live = session();
      attach.mockResolvedValue(live);
      const { result, rerender } = mount(api, { otSessionEpoch: 2 });
      await waitFor(() => expect(result.current.active).toBe(true));
      const attachOptions = attach.mock.calls[0]?.[0] as { onFailure(error: unknown): void };
      act(() => attachOptions.onFailure(new Error("diverged for good")));
      rerender({ otSessionEpoch: undefined });
      await waitFor(() => expect(result.current.active).toBe(false));
      expect(result.current.canMoveSolo()).toBe(false);
    });

    it("recovers after a failed attach once a later attach succeeds and leaves", async () => {
      const { api } = fakeApi();
      attach.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(session());
      const { result, rerender } = mount(api, { otSessionEpoch: 1 });
      await act(async () => {});
      expect(result.current.canMoveSolo()).toBe(false);
      rerender({ otSessionEpoch: undefined });
      await act(async () => {});
      rerender({ otSessionEpoch: 2 });
      await waitFor(() => expect(result.current.active).toBe(true));
      rerender({ otSessionEpoch: undefined });
      await waitFor(() => expect(result.current.active).toBe(false));
      expect(result.current.canMoveSolo()).toBe(true);
    });

    describe("with the real socket (connection)", () => {
      /** A Convex client stand-in: the socket the test drops and restores. */
      const socket = () => {
        const state = { isWebSocketConnected: true, connectionCount: 1 };
        const subscribers = new Set<(next: typeof state) => void>();
        const connection = {
          connectionState: () => ({ ...state }),
          subscribeToConnectionState: (cb: (next: typeof state) => void) => {
            subscribers.add(cb);
            return () => subscribers.delete(cb);
          },
        };
        return {
          connection,
          drop: () =>
            act(() => {
              state.isWebSocketConnected = false;
              subscribers.forEach((cb) => cb({ ...state }));
            }),
          reconnect: () =>
            act(() => {
              state.isWebSocketConnected = true;
              state.connectionCount += 1;
              subscribers.forEach((cb) => cb({ ...state }));
            }),
        };
      };
      /** Heartbeats the test settles one by one, like a server that answers when it is told to. */
      const slowApi = () => {
        const { api } = fakeApi();
        const pending: Array<() => void> = [];
        vi.mocked(api.heartbeat).mockImplementation(
          () =>
            new Promise((resolve) => {
              pending.push(() => resolve({ sessionToken: "tok" }));
            }),
        );
        return { api, answer: () => act(async () => pending.shift()?.()) };
      };
      const settle = () =>
        act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
        });

      it("stays closed until the first heartbeat of this connection resolves", async () => {
        const { connection } = socket();
        const { api, answer } = slowApi();
        const { result } = mount(api, { connection });
        expect(result.current.canMoveSolo()).toBe(false);

        await answer();
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));
      });

      it("closes when the socket drops while the host's online flag still says online", async () => {
        const { connection, drop } = socket();
        const { api, answer } = slowApi();
        const { result } = mount(api, { connection, enabled: true });
        await answer();
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));

        await drop();

        // `enabled` (the host's online flag) never changed, and no render happened.
        expect(result.current.canMoveSolo()).toBe(false);
      });

      it("refuses the cached session answer through a reconnect until a new heartbeat resolves", async () => {
        const { connection, drop, reconnect } = socket();
        const { api, answer } = slowApi();
        const { result } = mount(api, { connection, otSessionEpoch: undefined });
        await answer();
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));

        await drop();
        await reconnect();

        // The cached "no live session" is back on a new socket, not yet refreshed by the server.
        expect(api.heartbeat).toHaveBeenCalledTimes(2); // the reconnect asks at once, not in 30 s
        expect(result.current.canMoveSolo()).toBe(false);

        await answer();
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));
      });

      it("stays closed when the refreshed doc turned out to have a live session", async () => {
        const { connection, drop, reconnect } = socket();
        const { api, answer } = slowApi();
        const { result, rerender } = mount(api, { connection, otSessionEpoch: undefined });
        await answer();
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));

        await drop();
        await reconnect();
        rerender({ connection, otSessionEpoch: 4 }); // the first transition says someone went live
        await answer();
        await settle();

        expect(result.current.canMoveSolo()).toBe(false);
      });

      it("cancels every pending confirmation on unmount, not only the latest", async () => {
        const { connection, drop, reconnect } = socket();
        const { api } = fakeApi();
        const settleBeat: Array<() => void> = [];
        vi.mocked(api.heartbeat).mockImplementation(
          () => new Promise((resolve) => settleBeat.push(() => resolve({ sessionToken: "tok" }))),
        );
        const { unmount } = mount(api, { connection });
        await drop();
        await reconnect();
        expect(settleBeat).toHaveLength(2);

        // Both beats resolve before their confirm timers run, then the editor goes away.
        settleBeat.forEach((resolve) => resolve());
        await Promise.resolve();
        await Promise.resolve();
        unmount();
        const reads = vi.spyOn(connection, "connectionState");
        await settle();

        // A timer that survived the cleanup would read the socket to confirm.
        expect(reads).not.toHaveBeenCalled();
      });

      it("does not trust a heartbeat that was queued before the reconnect", async () => {
        const { connection, drop, reconnect } = socket();
        const { api, answer } = slowApi();
        const { result } = mount(api, { connection });
        await drop();
        await reconnect();
        expect(api.heartbeat).toHaveBeenCalledTimes(2);

        await answer(); // the heartbeat of the old connection, resent by Convex
        await settle();
        expect(result.current.canMoveSolo()).toBe(false);

        await answer(); // the one this connection asked for
        await waitFor(() => expect(result.current.canMoveSolo()).toBe(true));
      });
    });

    it("is closed after unmount, for a gesture that outlives the editor", async () => {
      const { api } = fakeApi();
      const { result, unmount } = mount(api);
      const { canMoveSolo } = result.current;
      expect(canMoveSolo()).toBe(true);
      unmount();
      expect(canMoveSolo()).toBe(false);
    });
  });
});
