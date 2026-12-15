import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

/** Commands a mounted screen can perform for the command menu and the global shortcuts. */
export type CommandId = "new-issue" | "search-docs";

export type CommandRegistry = {
  /**
   * Runs the newest handler registered for `id` and returns `true`. With none mounted it returns
   * `false` and remembers the request: the next handler that registers for `id` runs it once, so
   * the caller can navigate to a screen that owns the command and the command still happens. A
   * request older than `PENDING_MS` is dropped, so a screen mounted much later never opens a
   * dialog nobody asked for.
   */
  request(id: CommandId): boolean;
  /** Adds a handler; the returned function removes it. */
  register(id: CommandId, handler: () => void): () => void;
};

/** How long a request with no handler waits for one to mount. */
export const PENDING_MS = 5_000;

const Context = createContext<CommandRegistry | null>(null);

/** Creates the registry; exported for tests and for apps that need it outside React. */
export function createCommandRegistry(now: () => number = Date.now): CommandRegistry {
  const handlers = new Map<CommandId, (() => void)[]>();
  const pending = new Map<CommandId, number>();
  return {
    request(id) {
      const stack = handlers.get(id);
      const handler = stack?.[stack.length - 1];
      if (handler === undefined) {
        pending.set(id, now());
        return false;
      }
      pending.delete(id);
      handler();
      return true;
    },
    register(id, handler) {
      const stack = handlers.get(id) ?? [];
      stack.push(handler);
      handlers.set(id, stack);
      const requestedAt = pending.get(id);
      pending.delete(id);
      if (requestedAt !== undefined && now() - requestedAt <= PENDING_MS) handler();
      return () => {
        const current = handlers.get(id) ?? [];
        const index = current.lastIndexOf(handler);
        if (index !== -1) current.splice(index, 1);
      };
    },
  };
}

export function CommandRegistryProvider({ children }: { children: ReactNode }) {
  const registry = useMemo(createCommandRegistry, []);
  return <Context.Provider value={registry}>{children}</Context.Provider>;
}

/** The registry, or `null` outside a provider (a screen rendered alone in a test). */
export function useCommandRegistry(): CommandRegistry | null {
  return useContext(Context);
}

/**
 * Registers `handler` for `id` while the calling component is mounted and `enabled` is true. The
 * latest `handler` is always the one that runs, without re-registering on every render.
 */
export function useCommandHandler(id: CommandId, handler: () => void, enabled = true): void {
  const registry = useContext(Context);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (registry === null || !enabled) return;
    return registry.register(id, () => latest.current());
  }, [registry, id, enabled]);
}
