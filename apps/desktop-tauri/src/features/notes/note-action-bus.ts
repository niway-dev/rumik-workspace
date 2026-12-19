import { useEffect, useRef } from "react";
import type { NoteAction } from "@/lib/deep-link";

/** A repeat of the same action inside this window is one press (key auto-repeat, a double link). */
export const NOTE_ACTION_DEBOUNCE_MS = 750;
/** A request nobody took (signed out, no server yet) is dropped after this long, never replayed late. */
export const NOTE_ACTION_TTL_MS = 30_000;

type Handler = (action: NoteAction) => void;

/**
 * Carries a Quick Notes action from where it arrives (a global shortcut or a `rumik://notes/*`
 * link, both through the deep-link relay above the session) to the signed-in shell that can act
 * on it. It holds the latest request until a shell subscribes, so a cold launch from a link still
 * opens the note once the workspace is ready.
 */
export class NoteActionBus {
  private handler: Handler | null = null;
  private parked: { action: NoteAction; at: number } | null = null;
  private last: { action: NoteAction; at: number } | null = null;

  constructor(private readonly now: () => number = () => Date.now()) {}

  request(action: NoteAction): void {
    const at = this.now();
    const repeat =
      this.last !== null &&
      this.last.action === action &&
      at - this.last.at < NOTE_ACTION_DEBOUNCE_MS;
    // The window slides on every request, suppressed ones included: a held key repeats every 30 to
    // 50 ms and must stay one press until it is released.
    this.last = { action, at };
    if (repeat) return;
    if (this.handler !== null) {
      this.handler(action);
      return;
    }
    this.parked = { action, at };
  }

  /** Subscribes the one shell; resolves a parked request that is still fresh. */
  subscribe(handler: Handler): () => void {
    this.handler = handler;
    const parked = this.parked;
    this.parked = null;
    if (parked !== null && this.now() - parked.at <= NOTE_ACTION_TTL_MS) handler(parked.action);
    return () => {
      if (this.handler === handler) this.handler = null;
    };
  }
}

/** The app's one bus: the deep-link relay writes to it, the desktop shell reads from it. */
export const noteActionBus = new NoteActionBus();

/** Runs `onAction` for every Quick Notes action while the component is mounted. */
export function useNoteActionRequests(onAction: Handler, bus: NoteActionBus = noteActionBus): void {
  const latest = useRef(onAction);
  latest.current = onAction;
  useEffect(() => bus.subscribe((action) => latest.current(action)), [bus]);
}
