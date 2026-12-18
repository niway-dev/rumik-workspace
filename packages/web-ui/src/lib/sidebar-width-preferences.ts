import { useSyncExternalStore } from "react";

/**
 * The width of each resizable sidebar, kept on this device only (`localStorage`, in the web app
 * and the desktop webview alike). Every sidebar reads the store through `useSidebarWidth`, so a
 * drag reaches the sidebar at once and a second window follows through the `storage` event.
 */
export type SidebarId = "workspace" | "docs";

export type SidebarLimits = { min: number; max: number; default: number };

export const SIDEBAR_LIMITS: Record<SidebarId, SidebarLimits> = {
  workspace: { min: 200, max: 400, default: 240 },
  docs: { min: 220, max: 480, default: 256 },
};

export const SIDEBAR_WIDTH_STORAGE_KEY = "rumik.sidebarWidths";

type Widths = Record<SidebarId, number>;

/** A width kept inside the sidebar's limits; a value that is not a number is the default. */
export function clampSidebarWidth(id: SidebarId, width: number): number {
  const { min, max, default: fallback } = SIDEBAR_LIMITS[id];
  if (!Number.isFinite(width)) return fallback;
  return Math.min(max, Math.max(min, Math.round(width)));
}

const defaults = (): Widths => ({
  workspace: SIDEBAR_LIMITS.workspace.default,
  docs: SIDEBAR_LIMITS.docs.default,
});

const DEFAULT_WIDTHS: Widths = defaults();

const listeners = new Set<() => void>();
let cache: Widths | null = null;
let unpersisted: Widths | null = null;

function read(): Widths {
  try {
    const raw = globalThis.localStorage?.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw === undefined) return DEFAULT_WIDTHS;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT_WIDTHS;
    const stored = value as Record<string, unknown>;
    const pick = (id: SidebarId): number => {
      const width = stored[id];
      return typeof width === "number" ? clampSidebarWidth(id, width) : SIDEBAR_LIMITS[id].default;
    };
    return { workspace: pick("workspace"), docs: pick("docs") };
  } catch {
    // Storage is unavailable or the value is not JSON: the defaults read fine.
    return DEFAULT_WIDTHS;
  }
}

/** The current widths: ones storage refused to keep, else what storage holds. */
function current(): Widths {
  return unpersisted ?? read();
}

function snapshot(): Widths {
  cache ??= current();
  return cache;
}

/** The stored width of one sidebar, always inside its limits. */
export function getSidebarWidth(id: SidebarId): number {
  return snapshot()[id];
}

function emit(): void {
  cache = null;
  for (const listener of listeners) listener();
}

/** Keep a width (clamped). Merges over the current widths, as another window may have changed the other sidebar. */
export function setSidebarWidth(id: SidebarId, width: number): void {
  const next = { ...current(), [id]: clampSidebarWidth(id, width) };
  try {
    globalThis.localStorage?.setItem(SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify(next));
    unpersisted = null;
  } catch {
    // Storage is full or blocked: the width still applies until the page closes.
    unpersisted = next;
  }
  emit();
}

/** Back to the default width, as a double click on the handle does. */
export const resetSidebarWidth = (id: SidebarId): void =>
  setSidebarWidth(id, SIDEBAR_LIMITS[id].default);

function subscribe(listener: () => void): () => void {
  // Storage events are seen only while someone listens, so the cache is trusted only then.
  if (listeners.size === 0) cache = null;
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SIDEBAR_WIDTH_STORAGE_KEY) return;
    // Another window stored newer widths; they replace ones this window could not keep.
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
 * A sidebar's width, as a live value. Server rendering and the first client render use the
 * default, so hydration matches; the stored width applies right after.
 */
export function useSidebarWidth(id: SidebarId): number {
  return useSyncExternalStore(
    subscribe,
    () => getSidebarWidth(id),
    () => SIDEBAR_LIMITS[id].default,
  );
}

/** Test seam: forget the cached value so the next read goes to storage. */
export function resetSidebarWidthCache(): void {
  cache = null;
  unpersisted = null;
}
