import { describe, expect, it, vi } from "vitest";
import {
  NOTE_ACTION_DEBOUNCE_MS,
  NOTE_ACTION_TTL_MS,
  NoteActionBus,
  type OpenNoteRequest,
} from "./note-action-bus";

function clock(start = 1_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

const openNote = (
  noteId: string,
  expiresAtMs = 10_000,
  profileKey = "profile-1",
): OpenNoteRequest => ({ kind: "openNote", noteId, profileKey, expiresAtMs });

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

  it("delivers an open-note request with its profile and expiry and debounces the same note", () => {
    const time = clock();
    const bus = new NoteActionBus(time.now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request(openNote("n1"));
    time.advance(NOTE_ACTION_DEBOUNCE_MS - 1);
    bus.request(openNote("n1"));
    expect(handler).toHaveBeenCalledExactlyOnceWith(openNote("n1"));
    time.advance(NOTE_ACTION_DEBOUNCE_MS);
    bus.request(openNote("n1"));
    expect(handler).toHaveBeenCalledTimes(2);
  });

  it("does not debounce a different note, another profile, or a string action", () => {
    const bus = new NoteActionBus(clock().now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request(openNote("n1", 10_000, "profile-1"));
    bus.request(openNote("n2", 10_000, "profile-1"));
    bus.request(openNote("n2", 10_000, "profile-2"));
    bus.request("open");
    bus.request(openNote("n2", 10_000, "profile-1"));
    expect(handler.mock.calls).toEqual([
      [openNote("n1", 10_000, "profile-1")],
      [openNote("n2", 10_000, "profile-1")],
      [openNote("n2", 10_000, "profile-2")],
      ["open"],
      [openNote("n2", 10_000, "profile-1")],
    ]);
  });

  it("a later request replaces a parked open-note one before a shell subscribes", () => {
    const bus = new NoteActionBus(clock().now);
    bus.request(openNote("n3"));
    bus.request("new");
    const handler = vi.fn();
    bus.subscribe(handler);
    expect(handler).toHaveBeenCalledExactlyOnceWith("new");
  });

  it("keeps the original expiry of a parked open-note request", () => {
    const time = clock(1_000);
    const bus = new NoteActionBus(time.now);
    bus.request(openNote("n4", 1_500));
    time.advance(499);
    const handler = vi.fn();
    bus.subscribe(handler);
    expect(handler).toHaveBeenCalledExactlyOnceWith(openNote("n4", 1_500));

    const later = new NoteActionBus(time.now);
    later.request(openNote("n5", 1_500));
    time.advance(1);
    const expired = vi.fn();
    later.subscribe(expired);
    expect(expired).not.toHaveBeenCalled();
  });

  it("drops an open-note request that is already expired", () => {
    const bus = new NoteActionBus(clock(2_000).now);
    const handler = vi.fn();
    bus.subscribe(handler);
    bus.request(openNote("n6", 2_000));
    expect(handler).not.toHaveBeenCalled();
  });
});
