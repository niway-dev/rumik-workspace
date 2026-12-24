import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NoteActionBus } from "./note-action-bus";
import {
  useOpenNoteRequests,
  type OpenNotePayload,
  type OpenNoteSource,
} from "./use-open-note-requests";

const PROFILE = "profile-1";

const request = (overrides: Partial<OpenNotePayload> = {}): OpenNotePayload => ({
  requestId: 1,
  noteId: "n1",
  profileKey: PROFILE,
  expiresAtMs: Date.now() + 60_000,
  ...overrides,
});

function fakeSource(pending: OpenNotePayload | null = null) {
  let emit: ((request: OpenNotePayload) => void) | null = null;
  let parked = pending;
  const listen = vi.fn(async (handler: (request: OpenNotePayload) => void) => {
    emit = handler;
    return () => {
      emit = null;
    };
  });
  const peekPending = vi.fn(async () => parked);
  const acknowledge = vi.fn(async (requestId: number) => {
    if (parked?.requestId !== requestId) return false;
    parked = null;
    return true;
  });
  const source: OpenNoteSource = { listen, peekPending, acknowledge };
  return {
    source,
    emit: (value: OpenNotePayload) => act(() => emit?.(value)),
    listening: () => emit !== null,
    peekPending,
    acknowledge,
  };
}

describe("useOpenNoteRequests", () => {
  it("routes a delivered event to the note action bus and acknowledges its request id", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource();
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, fake.source, bus));
    await waitFor(() => expect(fake.listening()).toBe(true));
    await waitFor(() => expect(fake.peekPending).toHaveBeenCalledTimes(1));

    const one = request();
    fake.emit(one);
    expect(seen).toHaveBeenCalledExactlyOnceWith({
      kind: "openNote",
      noteId: one.noteId,
      profileKey: one.profileKey,
      expiresAtMs: one.expiresAtMs,
    });
    await waitFor(() => expect(fake.acknowledge).toHaveBeenCalledExactlyOnceWith(one.requestId));
    unmount();
    fake.emit(request({ requestId: 2, noteId: "n2" }));
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("peeks a parked request, delivers it, and only then acknowledges it", async () => {
    const order: string[] = [];
    const bus = new NoteActionBus(() => 1_000);
    bus.subscribe(() => order.push("deliver"));
    const fake = fakeSource(request());
    fake.acknowledge.mockImplementation(async () => {
      order.push("ack");
      return true;
    });
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, fake.source, bus));
    await waitFor(() => expect(order).toEqual(["deliver", "ack"]));
    unmount();
  });

  it("leaves a request that arrives before the replica is known for the profile to come", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const parked = request();
    const fake = fakeSource(parked);
    const { rerender, unmount } = renderHook(
      ({ profile }: { profile: string | null }) => useOpenNoteRequests(profile, fake.source, bus),
      { initialProps: { profile: null as string | null } },
    );
    await waitFor(() => expect(fake.listening()).toBe(true));
    fake.emit(parked);
    expect(fake.acknowledge).not.toHaveBeenCalled();
    rerender({ profile: PROFILE });
    await waitFor(() => expect(seen).toHaveBeenCalledOnce());
    expect(fake.acknowledge).toHaveBeenCalledExactlyOnceWith(parked.requestId);
    unmount();
  });

  it("leaves a parked request in Rust when unmounted before the peek starts or resolves", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    let emit: ((value: OpenNotePayload) => void) | null = null;
    let resolvePeek: ((value: OpenNotePayload | null) => void) | null = null;
    let parked: OpenNotePayload | null = request({ requestId: 9 });
    let peeks = 0;
    const acknowledge = vi.fn(async (requestId: number) => {
      if (parked?.requestId !== requestId) return false;
      parked = null;
      return true;
    });
    const source: OpenNoteSource = {
      listen: async (handler) => {
        emit = handler;
        return () => {
          emit = null;
        };
      },
      peekPending: () => {
        peeks += 1;
        if (peeks === 1) {
          return new Promise<OpenNotePayload | null>((resolve) => {
            resolvePeek = resolve;
          });
        }
        return Promise.resolve(parked);
      },
      acknowledge,
    };
    const first = renderHook(() => useOpenNoteRequests(PROFILE, source, bus));
    await waitFor(() => expect(resolvePeek).not.toBeNull());
    first.unmount();
    await act(async () => {
      resolvePeek?.(request({ requestId: 9 }));
    });
    expect(seen).not.toHaveBeenCalled();
    expect(acknowledge).not.toHaveBeenCalled();
    expect(emit).toBeNull();

    const second = renderHook(() => useOpenNoteRequests(PROFILE, source, bus));
    await waitFor(() =>
      expect(seen).toHaveBeenCalledExactlyOnceWith({
        kind: "openNote",
        noteId: "n1",
        profileKey: PROFILE,
        expiresAtMs: expect.any(Number),
      }),
    );
    await waitFor(() => expect(acknowledge).toHaveBeenCalledExactlyOnceWith(9));
    expect(peeks).toBe(2);
    second.unmount();
  });

  it("delivers the same request once when its event and parked inbox copy both arrive", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const one = request({ requestId: 4 });
    let emit: ((value: OpenNotePayload) => void) | null = null;
    let resolvePeek: ((value: OpenNotePayload | null) => void) | null = null;
    const acknowledge = vi.fn(async () => true);
    const source: OpenNoteSource = {
      listen: async (handler) => {
        emit = handler;
        return () => {};
      },
      peekPending: () =>
        new Promise<OpenNotePayload | null>((resolve) => {
          resolvePeek = resolve;
        }),
      acknowledge,
    };
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, source, bus));
    await waitFor(() => expect(emit).not.toBeNull());
    await waitFor(() => expect(resolvePeek).not.toBeNull());
    act(() => emit?.(one));
    await act(async () => {
      resolvePeek?.(one);
    });
    expect(seen).toHaveBeenCalledExactlyOnceWith({
      kind: "openNote",
      noteId: one.noteId,
      profileKey: one.profileKey,
      expiresAtMs: one.expiresAtMs,
    });
    expect(acknowledge).toHaveBeenCalledExactlyOnceWith(4);
    unmount();
  });

  it("drops requests for another profile and acknowledges them to clear the inbox", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource();
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, fake.source, bus));
    await waitFor(() => expect(fake.listening()).toBe(true));
    await waitFor(() => expect(fake.peekPending).toHaveBeenCalledTimes(1));

    const other = request({ requestId: 5, profileKey: "profile-2" });
    fake.emit(other);
    expect(seen).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.acknowledge).toHaveBeenCalledExactlyOnceWith(5));
    unmount();

    const parkedBus = new NoteActionBus(() => 1_000);
    const parkedSeen = vi.fn();
    parkedBus.subscribe(parkedSeen);
    const mounted = fakeSource(request({ requestId: 6, profileKey: "profile-2" }));
    const view = renderHook(() => useOpenNoteRequests(PROFILE, mounted.source, parkedBus));
    await waitFor(() => expect(mounted.acknowledge).toHaveBeenCalledExactlyOnceWith(6));
    expect(parkedSeen).not.toHaveBeenCalled();
    view.unmount();
  });

  it("drops an expired parked request and acknowledges it", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource(request({ requestId: 7, expiresAtMs: Date.now() - 1 }));
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, fake.source, bus));
    await waitFor(() => expect(fake.acknowledge).toHaveBeenCalledExactlyOnceWith(7));
    expect(seen).not.toHaveBeenCalled();
    unmount();
  });

  it("ignores an empty note id", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource();
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, fake.source, bus));
    await waitFor(() => expect(fake.listening()).toBe(true));
    fake.emit(request({ requestId: 8, noteId: "" }));
    expect(seen).not.toHaveBeenCalled();
    await waitFor(() => expect(fake.acknowledge).toHaveBeenCalledExactlyOnceWith(8));
    unmount();
  });

  it("stops listening without peeking when unmounted before listen resolves", async () => {
    const bus = new NoteActionBus(() => 1_000);
    let resolveListen: ((stop: () => void) => void) | null = null;
    const stop = vi.fn();
    const peekPending = vi.fn(async () => request());
    const source: OpenNoteSource = {
      listen: () => new Promise<() => void>((resolve) => (resolveListen = resolve)),
      peekPending,
      acknowledge: async () => false,
    };
    const { unmount } = renderHook(() => useOpenNoteRequests(PROFILE, source, bus));
    await waitFor(() => expect(resolveListen).not.toBeNull());
    unmount();
    await act(async () => {
      resolveListen?.(stop);
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(peekPending).not.toHaveBeenCalled();
  });

  it("logs a listener failure instead of throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bus = new NoteActionBus(() => 1_000);
    const source: OpenNoteSource = {
      listen: async () => {
        throw new Error("no event bridge");
      },
      peekPending: async () => null,
      acknowledge: async () => false,
    };
    renderHook(() => useOpenNoteRequests(PROFILE, source, bus));
    await waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();
  });
});
