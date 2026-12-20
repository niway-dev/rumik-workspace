import { useEffect, useRef } from "react";
import { createShortcutMatcher, currentOs, type ShortcutId } from "@rumik/web-ui";

/**
 * Runs a handler when the member types one of the registry's area chords (`G` then `I`, …). The
 * registry decides what counts as a chord and stands the chord down while the member types, a
 * dialog is open, a shortcut is being recorded or a dirty-editor bar is up; this hook only
 * listens and hands the entry's id to the matching handler. Entries without a handler are ignored.
 */
export function useAreaChords(handlers: Partial<Record<ShortcutId, () => void>>): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    const matcher = createShortcutMatcher({ app: "web", os: currentOs() });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const id = matcher.match(event);
      if (id === null) return;
      const handler = latest.current[id as ShortcutId];
      if (handler === undefined) return;
      event.preventDefault();
      handler();
    };
    // Captured, so a chord's second key is claimed before a bare-key listener sees it: `G C` goes
    // to the Calendar and does not also open the New menu, which a plain `C` opens.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
