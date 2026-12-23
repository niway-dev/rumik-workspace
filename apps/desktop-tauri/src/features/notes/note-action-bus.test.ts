import { describe, expect, it, vi } from "vitest";
import { NOTE_ACTION_DEBOUNCE_MS, NOTE_ACTION_TTL_MS, NoteActionBus } from "./note-action-bus";

function clock() {
  let now = 1_000;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

describe("NoteActionBus", () => {
  it("delivers a request to the subscriber", () => {
    const bus = new NoteActionBus(clock().now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request("new");
    expect(handler).toHaveBeenCalledExactlyOnceWith("new");
  });

  it("treats a repeat of the same action inside the debounce window as one press", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request("new");
    time.advance(NOTE_ACTION_DEBOUNCE_MS - 1);
    bus.request("new");
    expect(handler).toHaveBeenCalledTimes(1);
    time.advance(NOTE_ACTION_DEBOUNCE_MS);
    bus.request("new");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("keeps a held key's auto-repeat as one press by sliding the window", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    const handler = vi.fn();
    bus.subscribe(handler);
    for (let step = 0; step < 6; step += 1) {
      bus.request("new");
      time.advance(NOTE_ACTION_DEBOUNCE_MS - 50);
    }
    expect(handler).toHaveBeenCalledTimes(1);
    time.advance(NOTE_ACTION_DEBOUNCE_MS);
    bus.request("new");
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("does not debounce a different action", () => {
    const bus = new NoteActionBus(clock().now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request("new");
    bus.request("open");
    expect(handler.mock.calls).toEqual([["new"], ["open"]]);
  });

  it("parks the latest request until a shell subscribes", () => {
    const bus = new NoteActionBus(clock().now);
    bus.request("open");
    bus.request("new");
    const handler = vi.fn();
    bus.subscribe(handler);
    expect(handler).toHaveBeenCalledExactlyOnceWith("new");
  });

  it("drops a parked request nobody took in time", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    bus.request("new");
    time.advance(NOTE_ACTION_TTL_MS + 1);
    const handler = vi.fn();
    bus.subscribe(handler);
    expect(handler).not.toHaveBeenCalled();
  });

  it("replays a parked request only once and stops after unsubscribe", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    bus.request("new");
    const first = vi.fn();
    const stop = bus.subscribe(first);
    stop();
    const second = vi.fn();
    bus.subscribe(second);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    time.advance(NOTE_ACTION_DEBOUNCE_MS);
    stop();
    bus.request("open");
    expect(second).toHaveBeenCalledExactlyOnceWith("open");
  });

  it("delivers an open-note request and debounces a repeat of the same note", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request({ kind: "openNote", noteId: "n1" });
    time.advance(NOTE_ACTION_DEBOUNCE_MS - 1);
    bus.request({ kind: "openNote", noteId: "n1" });
    expect(handler).toHaveBeenCalledExactlyOnceWith({ kind: "openNote", noteId: "n1" });
    time.advance(NOTE_ACTION_DEBOUNCE_MS);
    bus.request({ kind: "openNote", noteId: "n1" });
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("does not debounce opening a different note or mixing with a string action", () => {
    const bus = new NoteActionBus(clock().now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request({ kind: "openNote", noteId: "n1" });
    bus.request({ kind: "openNote", noteId: "n2" });
    bus.request("open");
    bus.request({ kind: "openNote", noteId: "n2" });
    expect(handler.mock.calls).toEqual([
      [{ kind: "openNote", noteId: "n1" }],
      [{ kind: "openNote", noteId: "n2" }],
      ["open"],
      [{ kind: "openNote", noteId: "n2" }],
    ]);
  });

  it("parks an open-note request until a shell subscribes", () => {
    const bus = new NoteActionBus(clock().now);
    bus.request({ kind: "openNote", noteId: "n3" });
    bus.request("new");
    const handler = vi.fn();
    bus.subscribe(handler);
    expect(handler).toHaveBeenCalledExactlyOnceWith("new");
  });
});
