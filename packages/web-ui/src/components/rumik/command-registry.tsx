import type { ShortcutCommandId } from "@rumik/domain/shortcuts";
import { isShortcutSuppressed } from "../../lib/shortcuts/guard";
import { matchesShortcut } from "../../lib/shortcuts/matcher";
import { currentOs } from "../../lib/shortcuts/registry";
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";

/** Commands a mounted screen can perform for the command menu and the global shortcuts. */
export type CommandId = ShortcutCommandId;

export type CommandRegistry = {
  /**
   * Runs the newest handler registered for `id` and returns `true`. With none mounted it returns
   * `false` and remembers the request: the next handler that registers for `id` runs it once, so
   * the caller can navigate to a screen that owns the command and the command still happens. A
   * request older than `PENDING_MS` is dropped, so a screen mounted much later never opens a
   * dialog nobody asked for. With `wait: false` (the caller will not navigate anywhere) it
   * remembers nothing.
   */
  request(id: CommandId, options?: { wait?: boolean }): boolean;
  /** Adds a handler; the returned function removes it. */
  register(id: CommandId, handler: () => void, options?: { runPending?: boolean }): () => void;
};

/** How long a request with no handler waits for one to mount. */
export const PENDING_MS = 5_000;

const Context = createContext<CommandRegistry | null>(null);

/** Creates the registry; exported for tests and for apps that need it outside React. */
export function createCommandRegistry(now: () => number = Date.now): CommandRegistry {
  const handlers = new Map<CommandId, (() => void)[]>();
  const pending = new Map<CommandId, number>();
  return {
    request(id, { wait = true } = {}) {
      const stack = handlers.get(id);
      const handler = stack?.[stack.length - 1];
      if (handler === undefined) {
        if (wait) pending.set(id, now());
        return false;
      }
      pending.delete(id);
      handler();
      return true;
    },
    register(id, handler, { runPending = true } = {}) {
      const stack = handlers.get(id) ?? [];
      stack.push(handler);
      handlers.set(id, stack);
      const requestedAt = pending.get(id);
      pending.delete(id);
      if (runPending && requestedAt !== undefined && now() - requestedAt <= PENDING_MS) handler();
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
export function useCommandHandler(
  id: CommandId,
  handler: () => void,
  enabled = true,
  { runPending = true }: { runPending?: boolean } = {},
): void {
  const registry = useContext(Context);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => {
    if (registry === null || !enabled) return;
    return registry.register(id, () => latest.current(), { runPending });
  }, [registry, id, enabled, runPending]);
}

/**
 * A bare web shortcut key from the catalog: not a held key's repeat, no one has handled it, pressed
 * outside a field, an editor, a menu and a dialog. The stand-down rules (including the
 * shortcut-capture field and the dirty-editor bar) live in the shortcut registry's guard, shared
 * by every shortcut.
 */
function matchesBareWebShortcut(ref: "createIssue" | "newMenu", event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.repeat) return false;
  if (!matchesShortcut(ref, event, { app: "web", os: currentOs() })) return false;
  return !isShortcutSuppressed(event, document, true);
}

/** The web's Create issue key: a plain `C`, claimed by the capture-phase area matcher on `G C`. */
export function isCreateIssueKey(event: KeyboardEvent): boolean {
  return matchesBareWebShortcut("createIssue", event);
}

/** The web's New menu key: a plain `N` (browsers reserve `Cmd/Ctrl+N` for a new window). */
export function isNewMenuKey(event: KeyboardEvent): boolean {
  return matchesBareWebShortcut("newMenu", event);
}
