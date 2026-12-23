import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NoteActionBus } from "./note-action-bus";
import { useOpenNoteRequests, type OpenNoteSource } from "./use-open-note-requests";

function fakeSource(pending: string | null = null) {
  let emit: ((noteId: string) => void) | null = null;
  let parked = pending;
  const takePending = vi.fn(async () => {
    const value = parked;
    parked = null;
    return value;
  });
  const source: OpenNoteSource = {
    listen: async (handler) => {
      emit = handler;
      return () => {
        emit = null;
      };
    },
    takePending,
  };
  return {
    source,
    emit: (noteId: string) => act(() => emit?.(noteId)),
    takePending,
    listening: () => emit !== null,
  };
}

describe("useOpenNoteRequests", () => {
  it("routes a delivered event to the note action bus", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource();
    const { unmount } = renderHook(() => useOpenNoteRequests(fake.source, bus));
    await waitFor(() => expect(fake.listening()).toBe(true));
    await waitFor(() => expect(fake.takePending).toHaveBeenCalledTimes(1));

    fake.emit("n1");
    expect(seen).toHaveBeenCalledExactlyOnceWith({ kind: "openNote", noteId: "n1" });
    await waitFor(() => expect(fake.takePending).toHaveBeenCalledTimes(2));
    unmount();
    fake.emit("n2");
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("drains a request parked before the renderer subscribed", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const fake = fakeSource("n2");
    const { unmount } = renderHook(() => useOpenNoteRequests(fake.source, bus));
    await waitFor(() => expect(fake.takePending).toHaveBeenCalled());
    const seen = vi.fn();
    bus.subscribe(seen);
    expect(seen).toHaveBeenCalledExactlyOnceWith({ kind: "openNote", noteId: "n2" });
    unmount();
  });

  it("does not replay a stale parked note after a newer event arrived", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    let emit: ((noteId: string) => void) | null = null;
    let resolveParked: ((noteId: string | null) => void) | null = null;
    let takeCalls = 0;
    const source: OpenNoteSource = {
      listen: async (handler) => {
        emit = handler;
        return () => {};
      },
      takePending: () => {
        takeCalls += 1;
        if (takeCalls === 1) {
          return new Promise<string | null>((resolve) => (resolveParked = resolve));
        }
        return Promise.resolve(null);
      },
    };
    const { unmount } = renderHook(() => useOpenNoteRequests(source, bus));
    await waitFor(() => expect(emit).not.toBeNull());
    await waitFor(() => expect(resolveParked).not.toBeNull());

    fakeEmit(emit, "newer");
    fakeResolve(resolveParked, "older");
    await waitFor(() => expect(seen).toHaveBeenCalled());
    expect(seen).toHaveBeenCalledExactlyOnceWith({ kind: "openNote", noteId: "newer" });
    unmount();
  });

  it("ignores an empty note id and stops after unmount", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    const fake = fakeSource();
    const { unmount } = renderHook(() => useOpenNoteRequests(fake.source, bus));
    await waitFor(() => expect(fake.takePending).toHaveBeenCalled());
    fake.emit("");
    expect(seen).not.toHaveBeenCalled();
    unmount();
  });

  it("stops listening without draining when unmounted before listen resolves", async () => {
    const bus = new NoteActionBus(() => 1_000);
    const seen = vi.fn();
    bus.subscribe(seen);
    let resolveListen: ((stop: () => void) => void) | null = null;
    const stop = vi.fn();
    const takePending = vi.fn(async () => "parked");
    const source: OpenNoteSource = {
      listen: () => new Promise<() => void>((resolve) => (resolveListen = resolve)),
      takePending,
    };
    const { unmount } = renderHook(() => useOpenNoteRequests(source, bus));
    await waitFor(() => expect(resolveListen).not.toBeNull());
    unmount();
    await act(async () => {
      resolveListen?.(stop);
    });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(takePending).not.toHaveBeenCalled();
    expect(seen).not.toHaveBeenCalled();
  });

  it("logs a listener failure instead of throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const bus = new NoteActionBus(() => 1_000);
    const source: OpenNoteSource = {
      listen: async () => {
        throw new Error("no event bridge");
      },
      takePending: async () => null,
    };
    renderHook(() => useOpenNoteRequests(source, bus));
    await waitFor(() => expect(error).toHaveBeenCalled());
    error.mockRestore();
  });
});

function fakeEmit(emit: ((noteId: string) => void) | null, noteId: string): void {
  act(() => emit?.(noteId));
}

function fakeResolve(resolve: ((noteId: string | null) => void) | null, noteId: string): void {
  act(() => resolve?.(noteId));
}
