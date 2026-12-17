import { useSyncExternalStore } from "react";
import {
  DEFAULT_READING_FONT,
  DEFAULT_READING_SIZE,
  isReadingFont,
  isReadingSize,
  type ReadingFont,
  type ReadingSize,
} from "@rumik/tokens/reading";

/**
 * The reader's size and font, kept on this device only (`localStorage`, in the web app and the
 * desktop webview alike), so no Convex schema or synced row carries them. Every editor reads the
 * store through `useReadingPreferences`, so a change in the settings screen reaches the open
 * editors at once, and a second window follows through the `storage` event.
 */
export type ReadingPreferences = { size: ReadingSize; font: ReadingFont };

export const READING_STORAGE_KEY = "rumik.reading";

export const DEFAULT_READING_PREFERENCES: ReadingPreferences = {
  size: DEFAULT_READING_SIZE,
  font: DEFAULT_READING_FONT,
};

const listeners = new Set<() => void>();
let cache: ReadingPreferences | null = null;
let unpersisted: ReadingPreferences | null = null;

function read(): ReadingPreferences {
  try {
    const raw = globalThis.localStorage?.getItem(READING_STORAGE_KEY);
    if (raw === null || raw === undefined) return DEFAULT_READING_PREFERENCES;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_READING_PREFERENCES;
    const { size, font } = value as Record<string, unknown>;
    return {
      size: isReadingSize(size) ? size : DEFAULT_READING_SIZE,
      font: isReadingFont(font) ? font : DEFAULT_READING_FONT,
    };
  } catch {
    // Storage is unavailable or the value is not JSON: the defaults read fine.
    return DEFAULT_READING_PREFERENCES;
  }
}

/** The current choice: one storage refused to keep, else what storage holds. */
function current(): ReadingPreferences {
  return unpersisted ?? read();
}

/** The stored choice. The same object is returned until it changes, as a store snapshot must. */
export function getReadingPreferences(): ReadingPreferences {
  cache ??= current();
  return cache;
}

function emit(): void {
  cache = null;
  for (const listener of listeners) listener();
}

function write(next: ReadingPreferences): void {
  try {
    globalThis.localStorage?.setItem(READING_STORAGE_KEY, JSON.stringify(next));
    unpersisted = null;
  } catch {
    // Storage is full or blocked: the choice still applies until the page closes.
    unpersisted = next;
  }
  emit();
}

// Merge over the current choice, not the cache: another window may have changed the other field.
export const setReadingSize = (size: ReadingSize): void => write({ ...current(), size });

export const setReadingFont = (font: ReadingFont): void => write({ ...current(), font });

function subscribe(listener: () => void): () => void {
  // Storage events are seen only while someone listens, so the cache is trusted only then.
  if (listeners.size === 0) cache = null;
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== READING_STORAGE_KEY) return;
    // Another window stored a newer choice; it replaces one this window could not keep.
    unpersisted = null;
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
    if (listeners.size === 0) cache = null;
  };
}

/**
 * The reader's choice, as a live value. Server rendering and the first client render use the
 * defaults, so hydration matches; the stored choice applies right after.
 */
export function useReadingPreferences(): ReadingPreferences {
  return useSyncExternalStore(subscribe, getReadingPreferences, () => DEFAULT_READING_PREFERENCES);
}

/** Test seam: forget the cached value so the next read goes to storage. */
export function resetReadingPreferencesCache(): void {
  cache = null;
  unpersisted = null;
}
