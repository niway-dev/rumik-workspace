import { isTauri } from "@tauri-apps/api/core";
import { commands, events, type UpdateStatus } from "@/bindings";

/** The Rust core's updater (`updater.rs`), which downloads and installs. */
export type UpdateSource = {
  status(): Promise<UpdateStatus | null>;
  listen(handler: (status: UpdateStatus) => void): Promise<() => void>;
  check(): Promise<unknown>;
  restart(): Promise<unknown>;
};

export const tauriUpdateSource: UpdateSource = {
  status: async () => (isTauri() ? commands.updateStatus() : null),
  listen: async (handler) =>
    isTauri()
      ? events.updateStatusChanged.listen((event) => handler(event.payload))
      : () => undefined,
  check: () => commands.updateCheck(),
  restart: () => commands.updateRestart(),
};

/** Calls `handler` with the current state and with every later one. Returns how to stop. */
export function watchUpdateStatus(
  source: UpdateSource,
  handler: (status: UpdateStatus) => void,
): () => void {
  let live = true;
  // An event is newer than the status asked for on mount, whichever answers first.
  let heard = false;
  let stop: (() => void) | null = null;

  const start = async () => {
    const unlisten = await source.listen((status) => {
      if (!live) return;
      heard = true;
      handler(status);
    });
    if (!live) {
      unlisten();
      return;
    }
    stop = unlisten;
    const status = await source.status();
    if (live && !heard && status !== null) handler(status);
  };
  start().catch((error: unknown) => {
    console.error("could not read the update state", error);
  });

  return () => {
    live = false;
    stop?.();
  };
}

export function restartToUpdate(source: UpdateSource): void {
  source.restart().catch((error: unknown) => {
    console.error("could not restart to update", error);
  });
}
