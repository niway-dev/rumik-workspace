import { useEffect } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { commands, events } from "@/bindings";
import { noteActionBus, type NoteActionBus } from "./note-action-bus";

/** One resolved request as the renderer uses it (the generated binding allows null for floats). */
export interface OpenNotePayload {
  requestId: number;
  noteId: string;
  profileKey: string;
  expiresAtMs: number;
}

/** Where `OpenNoteRequested` arrives and where its parked copy lives. */
export interface OpenNoteSource {
  /** Subscribes to requests while the app runs; resolves to the unsubscribe function. */
  listen(handler: (request: OpenNotePayload) => void): Promise<() => void>;
  /** The request parked in Rust before this renderer subscribed, without consuming it. */
  peekPending(): Promise<OpenNotePayload | null>;
  /** Clears the parked request only when its id is still the current one. */
  acknowledge(requestId: number): Promise<boolean>;
}

type RawOpenNote = {
  requestId: number | null;
  noteId: string;
  profileKey: string;
  expiresAtMs: number | null;
};

const normalize = (value: RawOpenNote | null): OpenNotePayload | null =>
  value === null || value.requestId === null || value.expiresAtMs === null
    ? null
    : {
        requestId: value.requestId,
        noteId: value.noteId,
        profileKey: value.profileKey,
        expiresAtMs: value.expiresAtMs,
      };

export const tauriOpenNoteSource: OpenNoteSource = {
  listen: (handler) => {
    if (!isTauri()) return Promise.resolve(() => {});
    return events.openNoteRequested.listen((event) => {
      const request = normalize(event.payload);
      if (request !== null) handler(request);
    });
  },
  peekPending: async () => {
    if (!isTauri()) return null;
    return normalize(await commands.openNotePeekPending());
  },
  acknowledge: (requestId) =>
    isTauri() ? commands.openNoteAckPending(requestId) : Promise.resolve(false),
};

/**
 * Hands `OpenNoteRequested` events (tray and, later, the floating widget) for the active replica to
 * the note action bus. Peeking is non-destructive, so an unmount before the peek resolves leaves
 * the request parked. Delivery is acknowledged by its own request id after it happens, never
 * before, so an older acknowledgement cannot consume a newer request.
 */
export function useOpenNoteRequests(
  profileKey: string | null,
  source: OpenNoteSource = tauriOpenNoteSource,
  bus: NoteActionBus = noteActionBus,
): void {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    let latestEventId = 0;
    const seen = new Set<number>();
    const acknowledge = (requestId: number) => {
      void source.acknowledge(requestId).catch(() => undefined);
    };
    const deliver = (request: OpenNotePayload): boolean => {
      if (profileKey === null) return false;
      if (request.profileKey !== profileKey) return false;
      if (request.noteId === "") return false;
      if (Date.now() >= request.expiresAtMs) return false;
      bus.request({
        kind: "openNote",
        noteId: request.noteId,
        profileKey: request.profileKey,
        expiresAtMs: request.expiresAtMs,
      });
      return true;
    };
    const handleEvent = (request: OpenNotePayload) => {
      // No replica yet: leave the request parked, and the peek after the profile arrives takes it.
      if (profileKey === null) return;
      latestEventId = Math.max(latestEventId, request.requestId);
      if (seen.has(request.requestId)) return;
      seen.add(request.requestId);
      deliver(request);
      acknowledge(request.requestId);
    };

    void (async () => {
      try {
        const stop = await source.listen(handleEvent);
        if (!active) {
          stop();
          return;
        }
        unlisten = stop;
        const pending = await source.peekPending();
        if (!active || pending === null || profileKey === null) return;
        // A newer event already delivered or in flight wins; an older parked copy is stale.
        if (seen.has(pending.requestId) || pending.requestId < latestEventId) return;
        seen.add(pending.requestId);
        deliver(pending);
        acknowledge(pending.requestId);
      } catch (error: unknown) {
        console.error("[open-note] failed to listen for open-note requests", error);
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [profileKey, source, bus]);
}
