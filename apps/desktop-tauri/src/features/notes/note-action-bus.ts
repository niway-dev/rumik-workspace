import { useEffect, useRef } from "react";
import type { NoteAction } from "@/lib/deep-link";

/**
 * A request to open one existing note by id (from the tray or the recording widget). It carries
 * the recording's profile key and the one expiry fixed when Rust created the request.
 */
export type OpenNoteRequest = {
  kind: "openNote";
  noteId: string;
  profileKey: string;
  expiresAtMs: number;
};

/** Everything the shell acts on: the Quick Notes actions and opening a specific note. */
export type NoteRequest = NoteAction | OpenNoteRequest;

/** A repeat of the same request inside this window is one press (key auto-repeat, a double link). */
export const NOTE_ACTION_DEBOUNCE_MS = 750;
/** A Quick Notes action nobody took (signed out, no server yet) is dropped after this long. */
export const NOTE_ACTION_TTL_MS = 30_000;

type Handler = (request: NoteRequest) => void;

const sameRequest = (a: NoteRequest, b: NoteRequest): boolean =>
  a === b ||
  (typeof a !== "string" &&
    typeof b !== "string" &&
    a.noteId === b.noteId &&
    a.profileKey === b.profileKey);

const expired = (entry: { request: NoteRequest; at: number }, now: number): boolean =>
  typeof entry.request === "string"
    ? now - entry.at > NOTE_ACTION_TTL_MS
    : now >= entry.request.expiresAtMs;

/**
 * Carries a Quick Notes action or an open-note request from where it arrives (a global shortcut, a
 * `rumik://notes/*` link, the tray or the recording widget) to the signed-in shell that can act on
 * it. It holds the latest request until a shell subscribes, so a cold launch from a link or a click
 * while signed out still opens the note once the workspace is ready. An open-note request keeps the
 * expiry it was created with; its window is never restarted here.
 */
export class NoteActionBus {
  private handler: Handler | null = null;
  private parked: { request: NoteRequest; at: number } | null = null;
  private last: { request: NoteRequest; at: number } | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  request(request: NoteRequest): void {
    const at = this.now();
    if (typeof request !== "string" && at >= request.expiresAtMs) return;
    const repeat: boolean =
      this.last !== null &&
      sameRequest(this.last.request, request) &&
      at - this.last.at < NOTE_ACTION_DEBOUNCE_MS;
    // The window slides on every request, suppressed ones included: a held key repeats every 30 to
    // 50 ms and must stay one press until it is released.
    this.last = { request, at };
    if (repeat) return;
    if (this.handler !== null) {
      this.handler(request);
      return;
    }
    this.parked = { request, at };
  }

  /** Subscribes the one shell; resolves a parked request that is still fresh. */
  subscribe(handler: Handler): () => void {
    this.handler = handler;
    const parked = this.parked;
    this.parked = null;
    if (parked !== null && !expired(parked, this.now())) handler(parked.request);
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  }
}

/** The app's one bus: the deep-link relay and the tray route into it, the desktop shell reads it. */
export const noteActionBus = new NoteActionBus();

/** Runs `onRequest` for every Quick Notes action or open-note request while the component is mounted. */
export function useNoteActionRequests(
  onRequest: Handler,
  bus: NoteActionBus = noteActionBus,
): void {
  const latest = useRef(onRequest);
  latest.current = onRequest;
  useEffect(() => bus.subscribe((request) => latest.current(request)), [bus]);
}
