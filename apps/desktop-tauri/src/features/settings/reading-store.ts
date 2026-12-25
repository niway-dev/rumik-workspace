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
 * Reading size and font, read and written where `@rumik/web-ui` keeps them (`localStorage`,
 * `rumik.reading`). web-ui does not export its store, so this writes the same value and sends the
 * `storage` event its editors already listen to; `reading-store.test.tsx` guards that pairing.
 */
const KEY = "rumik.reading";

export type Reading = { size: ReadingSize; font: ReadingFont };

const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function parse(raw: string | null): Reading {
  let value: unknown = null;
  try {
    value = raw === null ? null : JSON.parse(raw);
  } catch {
    // Not JSON: the defaults read fine.
  }
  const { size, font } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  return {
    size: isReadingSize(size) ? size : DEFAULT_READING_SIZE,
    font: isReadingFont(font) ? font : DEFAULT_READING_FONT,
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function writeReading(change: Partial<Reading>): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...parse(readRaw()), ...change }));
  } catch {
    // Storage is full or blocked: nothing to keep.
    return;
  }
  window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
}

export function useReading(): Reading {
  return parse(useSyncExternalStore(subscribe, readRaw));
}
