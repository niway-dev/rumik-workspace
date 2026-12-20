import { useSyncExternalStore } from "react";

/**
 * The one width of the navigation panel, kept on this device only (`localStorage`, in the web app
 * and the desktop webview alike). Every area shares it: Home, Issues, Docs, Notes, Calendar and
 * Settings all render inside the same panel, so a drag in one is the width of all.
 *
 * It replaces the separate workspace (240) and docs (256) widths. Those live under another
 * storage key, which this store never reads: a member who resized one starts from the default.
 */
export type PanelLimits = { min: number; max: number; default: number };

export const PANEL_LIMITS: PanelLimits = { min: 220, max: 480, default: 272 };

export const PANEL_WIDTH_STORAGE_KEY = "rumik.panelWidth";

/** A width kept inside the limits; a value that is not a finite number is the default. */
export function clampPanelWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_LIMITS.default;
  return Math.min(PANEL_LIMITS.max, Math.max(PANEL_LIMITS.min, Math.round(width)));
}

const listeners = new Set<() => void>();
let cache: number | null = null;
let unpersisted: number | null = null;

function read(): number {
  try {
    const raw = globalThis.localStorage?.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.trim() === "") return PANEL_LIMITS.default;
    return clampPanelWidth(Number(raw));
  } catch {
    // Storage is unavailable: the default reads fine.
    return PANEL_LIMITS.default;
  }
}

/** The current width: one storage refused to keep, else what storage holds. */
function current(): number {
  return unpersisted ?? read();
}

/** The stored panel width, always inside the limits. */
export function getPanelWidth(): number {
  cache ??= current();
  return cache;
}

function emit(): void {
  cache = null;
  for (const listener of listeners) listener();
}

/** Keep a width (clamped). */
export function setPanelWidth(width: number): void {
  const next = clampPanelWidth(width);
  try {
    globalThis.localStorage?.setItem(PANEL_WIDTH_STORAGE_KEY, String(next));
    unpersisted = null;
  } catch {
    // Storage is full or blocked: the width still applies until the page closes.
    unpersisted = next;
  }
  emit();
}

/** Back to the default width, as a double click on the handle does. */
export const resetPanelWidth = (): void => setPanelWidth(PANEL_LIMITS.default);

function subscribe(listener: () => void): () => void {
  // Storage events are seen only while someone listens, so the cache is trusted only then.
  if (listeners.size === 0) cache = null;
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== PANEL_WIDTH_STORAGE_KEY) return;
    // Another window stored a newer width; it replaces one this window could not keep.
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
 * The panel width, as a live value. Server rendering and the first client render use the default,
 * so hydration matches; the stored width applies right after.
 */
export function usePanelWidth(): number {
  return useSyncExternalStore(subscribe, getPanelWidth, () => PANEL_LIMITS.default);
}

/** Test seam: forget the cached value so the next read goes to storage. */
export function resetPanelWidthCache(): void {
  cache = null;
  unpersisted = null;
}
