import { useSyncExternalStore } from "react";

/**
 * How the issue peek opens, kept on this device only (`localStorage`, in the web app and the
 * desktop webview alike): `side` floats over the right of the board or list, `modal` is centered
 * over a dimmed board, and `full` covers the whole content row. The header switches it, the layout
 * places the peek by it, and a second window follows through the `storage` event.
 */
export type PeekLayout = "side" | "modal" | "full";

export const PEEK_LAYOUT_STORAGE_KEY = "rumik.peekLayout";

const LAYOUTS: readonly PeekLayout[] = ["side", "modal", "full"];

const listeners = new Set<() => void>();
// A layout storage refused to keep still applies in this window.
let unpersisted: PeekLayout | null = null;

function read(): PeekLayout {
  if (unpersisted !== null) return unpersisted;
  try {
    const raw = globalThis.localStorage?.getItem(PEEK_LAYOUT_STORAGE_KEY);
    return LAYOUTS.find((layout) => layout === raw) ?? "side";
  } catch {
    return "side";
  }
}

export function getPeekLayout(): PeekLayout {
  return read();
}

export function setPeekLayout(layout: PeekLayout): void {
  try {
    globalThis.localStorage?.setItem(PEEK_LAYOUT_STORAGE_KEY, layout);
    unpersisted = null;
  } catch {
    unpersisted = layout;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === PEEK_LAYOUT_STORAGE_KEY) listener();
  };
  globalThis.addEventListener?.("storage", onStorage);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.("storage", onStorage);
  };
}

/** The current peek layout and its setter; every reader re-renders when it changes. */
export function usePeekLayout(): [PeekLayout, (layout: PeekLayout) => void] {
  const layout = useSyncExternalStore(subscribe, read, () => "side" as const);
  return [layout, setPeekLayout];
}
