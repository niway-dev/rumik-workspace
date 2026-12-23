import { useEffect } from "react";
import { commands, events } from "@/bindings";
import { noteActionBus, type NoteActionBus } from "./note-action-bus";

/** Where `OpenNoteRequested` arrives and where its parked request lives. */
export interface OpenNoteSource {
  /** Subscribes to requests while the app runs; resolves to the unsubscribe function. */
  listen(handler: (noteId: string) => void): Promise<() => void>;
  /** The request parked in Rust before this renderer subscribed, if any. */
  takePending(): Promise<string | null>;
}

export const tauriOpenNoteSource: OpenNoteSource = {
  listen: (handler) => events.openNoteRequested.listen((event) => handler(event.payload.noteId)),
  takePending: () => commands.openNoteTakePending(),
};

/**
 * Hands `OpenNoteRequested` events (tray and, later, the floating widget) to the note action bus.
 * It listens before draining the Rust inbox so a click before the listener mounted is still
 * delivered, and ignores a parked request once an event has arrived during the drain: that event
 * is the newer request.
 */
export function useOpenNoteRequests(
  source: OpenNoteSource = tauriOpenNoteSource,
  bus: NoteActionBus = noteActionBus,
): void {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    let receivedEvent = false;
    const deliver = (noteId: string) => {
      if (!active || noteId === "") return;
      bus.request({ kind: "openNote", noteId });
    };

    void (async () => {
      try {
        const stop = await source.listen((noteId) => {
          receivedEvent = true;
          deliver(noteId);
          // Clear the parked copy so a later reload does not replay this click.
          void source.takePending().catch(() => undefined);
        });
        if (!active) {
          stop();
          return;
        }
        unlisten = stop;
        const pending = await source.takePending();
        if (active && !receivedEvent && pending !== null) deliver(pending);
      } catch (error: unknown) {
        console.error("[open-note] failed to listen for open-note requests", error);
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [source, bus]);
}
