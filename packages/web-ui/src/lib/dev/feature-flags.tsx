"use client";

import { FEATURE_FLAGS, type FeatureFlagDefinition, type FeatureFlagId } from "@rumik/domain/flags";
import { createContext, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";

/** The one localStorage key the flag switches share. */
export const FEATURE_FLAG_STORAGE_KEY = "rumik.dev.flags";

type FlagValues = Readonly<Record<string, true>>;
type Listener = () => void;

type FeatureFlagStore = {
  flags: readonly FeatureFlagDefinition[];
  subscribe: (listener: Listener) => () => void;
  getSnapshot: () => FlagValues;
  setFlag: (id: string, value: boolean) => void;
};

const NO_FLAGS: FlagValues = Object.freeze({});
const serverSnapshot = (): FlagValues => NO_FLAGS;

function storageOrUndefined(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

function parseStored(raw: string | null, flags: readonly FeatureFlagDefinition[]): FlagValues {
  if (raw === null) return NO_FLAGS;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return NO_FLAGS;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return NO_FLAGS;
  const known = new Set(flags.map((flag) => flag.id));
  let values: Record<string, true> | null = null;
  for (const [id, value] of Object.entries(parsed)) {
    if (!known.has(id) || value !== true) continue;
    values ??= {};
    values[id] = true;
  }
  return values ?? NO_FLAGS;
}

function readStored(flags: readonly FeatureFlagDefinition[]): FlagValues {
  const storage = storageOrUndefined();
  if (storage === undefined) return NO_FLAGS;
  let raw: string | null;
  try {
    raw = storage.getItem(FEATURE_FLAG_STORAGE_KEY);
  } catch {
    return NO_FLAGS;
  }
  return parseStored(raw, flags);
}

function writeStored(values: FlagValues): void {
  const storage = storageOrUndefined();
  if (storage === undefined) return;
  try {
    storage.setItem(FEATURE_FLAG_STORAGE_KEY, JSON.stringify(values));
  } catch {
    // Storage can be blocked or full; the in-memory value still works for this session.
  }
}

function sameValues(a: FlagValues, b: FlagValues): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => b[key] === true);
}

function createStore(flags: readonly FeatureFlagDefinition[], enabled: boolean): FeatureFlagStore {
  if (!enabled) {
    return {
      flags,
      subscribe: () => () => undefined,
      getSnapshot: () => NO_FLAGS,
      setFlag: () => undefined,
    };
  }

  let values: FlagValues | null = null;
  let storageListenerAttached = false;
  const listeners = new Set<Listener>();

  const load = (): FlagValues => {
    values ??= readStored(flags);
    return values;
  };
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== FEATURE_FLAG_STORAGE_KEY) return;
    const next = readStored(flags);
    if (sameValues(load(), next)) return;
    values = next;
    emit();
  };

  return {
    flags,
    subscribe(listener) {
      listeners.add(listener);
      if (!storageListenerAttached && typeof window !== "undefined") {
        window.addEventListener("storage", onStorage);
        storageListenerAttached = true;
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && storageListenerAttached && typeof window !== "undefined") {
          window.removeEventListener("storage", onStorage);
          storageListenerAttached = false;
        }
      };
    },
    getSnapshot: load,
    setFlag(id, value) {
      if (!flags.some((flag) => flag.id === id)) return;
      const current = load();
      if (value) {
        if (current[id] === true) return;
        values = { ...current, [id]: true };
      } else {
        if (current[id] !== true) return;
        const next: Record<string, true> = {};
        for (const [key, on] of Object.entries(current)) {
          if (key !== id) next[key] = on;
        }
        values = next;
      }
      writeStored(values);
      emit();
    },
  };
}

const DISABLED_STORE = createStore(FEATURE_FLAGS, false);
const FeatureFlagsContext = createContext<FeatureFlagStore>(DISABLED_STORE);

export type FeatureFlagsProviderProps = {
  /** Whether this build shows dev tools. The app passes its own dev boolean. */
  enabled: boolean;
  /** Declared flags; a provider with another list is how tests inject flags. */
  flags?: readonly FeatureFlagDefinition[];
  children: ReactNode;
};

export function FeatureFlagsProvider({
  enabled,
  flags = FEATURE_FLAGS,
  children,
}: FeatureFlagsProviderProps) {
  const store = useMemo(() => createStore(flags, enabled), [flags, enabled]);
  return <FeatureFlagsContext.Provider value={store}>{children}</FeatureFlagsContext.Provider>;
}

function useFlagValues(): { store: FeatureFlagStore; values: FlagValues } {
  const store = useContext(FeatureFlagsContext);
  const values = useSyncExternalStore(store.subscribe, store.getSnapshot, serverSnapshot);
  return { store, values };
}

/** Whether a declared flag is on for this browser. Always false without a provider or when off. */
export function useFeatureFlag(id: FeatureFlagId): boolean {
  const { values } = useFlagValues();
  return values[String(id)] === true;
}

export type FeatureFlagSwitch = FeatureFlagDefinition & { value: boolean };

export type FeatureFlagSwitches = {
  /** The definitions in registry order, each with its value on this device. */
  flags: readonly FeatureFlagSwitch[];
  /** Toggles a known flag; an unknown id is ignored. */
  setFlag: (id: string, value: boolean) => void;
};

/** The switches for the Developer settings view and tests. */
export function useFeatureFlagSwitches(): FeatureFlagSwitches {
  const { store, values } = useFlagValues();
  return useMemo(
    () => ({
      flags: store.flags.map((flag) => ({ ...flag, value: values[flag.id] === true })),
      setFlag: store.setFlag,
    }),
    [store, values],
  );
}
