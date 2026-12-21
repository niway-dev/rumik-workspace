import { useEffect, useRef } from "react";
import { createShortcutMatcher, type ShortcutId } from "@rumik/web-ui";
import { isCapturingShortcut } from "@/lib/shortcut-capture";
import { isMac } from "@/features/tabs/native-window";

/**
 * Runs a handler when the member types one of the registry's area chords (`G` then `I`, ...) or a
 * bare registry key such as `C` (create issue). The matcher resolves a pending chord before a bare
 * key and stands down while the member types, a dialog or menu is open, Settings records a shortcut
 * or the dirty-editor bar is up; this hook only listens and hands the entry's id to the matching
 * handler. Entries without a handler are ignored.
 */
export function useDesktopAreaChords(handlers: Partial<Record<ShortcutId, () => void>>): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const matcher = createShortcutMatcher({
      app: "desktop",
      os: isMac() ? "mac" : "other",
      blocked: isCapturingShortcut,
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const id = matcher.match(event);
      if (id === null) return;
      const handler = latest.current[id as ShortcutId];
      if (handler === undefined) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
