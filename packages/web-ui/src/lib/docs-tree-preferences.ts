import { useSyncExternalStore } from "react";
import type { DocsSort } from "@rumik/domain/docs";

/**
 * How the Docs explorer draws its trees: a preference of this device (`localStorage`). A change
 * reaches every explorer at once, and a second window follows through the `storage` event.
 */
export type DocsTreePreferences = {
  /** Folders whose only child is a folder shown as one `a/b` row. */
  compact: boolean;
  setCompact(value: boolean): void;
  /** The order of the docs inside each folder. */
  sort: DocsSort;
  setSort(value: DocsSort): void;
};

const COMPACT_KEY = "rumik.docs.compact";
const SORT_KEY = "rumik.docs.sort";

const listeners = new Set<() => void>();
// The choices storage refused to keep, by key.
const unpersisted = new Map<string, string>();

function read(key: string): string | null {
  const kept = unpersisted.get(key);
  if (kept !== undefined) return kept;
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

const readCompact = (): boolean => read(COMPACT_KEY) === "1";

const readSort = (): DocsSort => (read(SORT_KEY) === "updated" ? "updated" : "name");

function emit(): void {
  for (const listener of listeners) listener();
}

function write(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
    unpersisted.delete(key);
  } catch {
    // Storage is full or blocked: the choice still applies until the page closes.
    unpersisted.set(key, value);
  }
  emit();
}

const setCompact = (value: boolean): void => write(COMPACT_KEY, value ? "1" : "0");

const setSort = (value: DocsSort): void => write(SORT_KEY, value);

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    // Another window stored a newer choice; it replaces one this window could not keep.
    if (event.key === null) unpersisted.clear();
    else unpersisted.delete(event.key);
    emit();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Server rendering and the first client render use the defaults, so hydration matches. */
export function useDocsTreePreferences(): DocsTreePreferences {
  const compact = useSyncExternalStore(subscribe, readCompact, () => false);
  const sort = useSyncExternalStore(subscribe, readSort, (): DocsSort => "name");
  return { compact, setCompact, sort, setSort };
}

/** Test seam: forget the choices storage refused to keep. */
export function resetDocsTreePreferences(): void {
  unpersisted.clear();
}
