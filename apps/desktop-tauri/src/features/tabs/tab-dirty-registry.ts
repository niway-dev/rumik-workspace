import type { DescriptionFlushResult } from "@rumik/web-ui";

/** What a mounted editor tells the tabs: whether it holds unsaved text, and how to save it. */
export type DirtyEntry = {
  isDirty(): boolean;
  flush(): Promise<DescriptionFlushResult>;
};

/**
 * The editors that are mounted right now, so the tab provider can ask them before it unmounts one
 * (a tab switch, a close, a history step, hide-to-tray). Only the active tab mounts an editor, so
 * there is normally one entry. Plain data and callbacks, no React: the provider owns the instance.
 */
export type TabDirtyRegistry = {
  /** Returns the function that unregisters the entry. */
  register(entry: DirtyEntry): () => void;
  isDirty(): boolean;
  /** An editor's dirty state changed: tells the subscribers (the tab's dirty dot). */
  notify(): void;
  subscribe(listener: () => void): () => void;
  /** Flushes every editor. `blocked` wins over `saved`, which wins over `clean`. */
  flushAll(): Promise<DescriptionFlushResult>;
};

export function createTabDirtyRegistry(): TabDirtyRegistry {
  const entries = new Set<DirtyEntry>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    register(entry) {
      entries.add(entry);
      notify();
      return () => {
        entries.delete(entry);
        notify();
      };
    },
    isDirty: () => [...entries].some((entry) => entry.isDirty()),
    notify,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async flushAll() {
      const results = await Promise.all(
        [...entries].map((entry) =>
          // A flush that throws, or rejects, counts as blocked: the typed text must never be
          // dropped silently. Starting it inside a promise also catches a synchronous throw.
          Promise.resolve()
            .then(() => entry.flush())
            .catch((): DescriptionFlushResult => "blocked"),
        ),
      );
      if (results.includes("blocked")) return "blocked";
      return results.includes("saved") ? "saved" : "clean";
    },
  };
}
