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
  detach: vi.fn(),
});
const options = (api: DocCollabApi, over: Partial<Parameters<typeof useDocCollab>[0]> = {}) => ({
  api,
  port,
  enabled: true,
  otSessionEpoch: undefined,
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

  it("reports a failed attach", async () => {
    const { api } = fakeApi();
    attach.mockRejectedValue(new Error("boom"));
    const onFailure = vi.fn();
    renderHook(() => useDocCollab(options(api, { otSessionEpoch: 1, onFailure })));
    await waitFor(() => expect(onFailure).toHaveBeenCalled());
  });
});
