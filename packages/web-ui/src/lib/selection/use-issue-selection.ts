import type { ShortcutApp, ShortcutOs } from "@rumik/domain/shortcuts";
import { useCallback, useEffect, useRef, useState } from "react";
import { isPlainEscape } from "../../hooks/use-keyboard-layer";
import {
  isDialogOpen,
  isOverlayOpen,
  isShortcutSuppressed,
  isTypingTarget,
} from "../shortcuts/guard";
import { matchesShortcut } from "../shortcuts/matcher";
import { rangeOf, retainVisible } from "./selection";

export type IssueSelectionOptions = {
  app: ShortcutApp;
  os: ShortcutOs;
  resetKey: string;
  enabled: boolean;
  blockedReason: string | null;
  canSelect(id: string): boolean;
  onRefuse(reason: string): void;
};

export type IssueSelection = {
  ids: ReadonlySet<string>;
  blockedReason: string | null;
  check(id: string, range: boolean): void;
  selectAll(): void;
  clear(): void;
  setOrder(order: readonly string[]): void;
};

const NONE: ReadonlySet<string> = new Set();
const ISSUE_ELEMENT = "[data-issue-row], [data-board-card]";

function ownsEscape(target: EventTarget | null): boolean {
  return (
    isTypingTarget(target) ||
    isOverlayOpen(document) ||
    isDialogOpen(document) ||
    document.querySelector('[role="menu"], [role="listbox"], [data-board-lifted]') !== null
  );
}

export function useIssueSelection(options: IssueSelectionOptions): IssueSelection {
  const { resetKey, enabled, blockedReason } = options;
  const [ids, setIds] = useState<ReadonlySet<string>>(NONE);
  const order = useRef<readonly string[]>([]);
  const anchor = useRef<string | null>(null);
  const latest = useRef(options);
  latest.current = options;
  const idsRef = useRef(ids);
  idsRef.current = ids;

  const clear = useCallback(() => {
    anchor.current = null;
    setIds(NONE);
  }, []);
  const check = useCallback((id: string, range: boolean) => {
    const { blockedReason: reason, canSelect, onRefuse } = latest.current;
    if (reason !== null) {
      onRefuse(reason);
      return;
    }
    if (!canSelect(id)) return;
    if (range) {
      const span = rangeOf(order.current, anchor.current, id).filter(canSelect);
      anchor.current ??= id;
      setIds((current) => new Set([...current, ...span]));
      return;
    }
    anchor.current = id;
    setIds((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const selectAll = useCallback(() => {
    const { blockedReason: reason, canSelect, onRefuse } = latest.current;
    if (reason !== null) {
      onRefuse(reason);
      return;
    }
    setIds(new Set(order.current.filter(canSelect)));
  }, []);
  const setOrder = useCallback((next: readonly string[]) => {
    order.current = next;
    setIds((current) => retainVisible(current, next));
  }, []);

  useEffect(() => {
    clear();
  }, [resetKey, clear]);
  const usable = enabled && blockedReason === null;
  useEffect(() => {
    if (!usable) clear();
  }, [usable, clear]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const { app, os, enabled: on } = latest.current;
      if (isPlainEscape(event)) {
        if (idsRef.current.size === 0 || ownsEscape(event.target)) return;
        event.preventDefault();
        event.stopPropagation();
        clear();
        return;
      }
      if (!on || isTypingTarget(event.target) || isShortcutSuppressed(event, document, true))
        return;
      if (matchesShortcut("selectAll", event, { app, os })) {
        event.preventDefault();
        selectAll();
        return;
      }
      if (!matchesShortcut("toggleSelect", event, { app, os })) return;
      const element = document.activeElement?.closest(ISSUE_ELEMENT);
      const id =
        element?.getAttribute("data-issue-row") ?? element?.getAttribute("data-board-card");
      if (id == null) return;
      event.preventDefault();
      check(id, false);
    };
    // Keep the capture phase, so Esc clears the selection before anything else closes: docs/features/issues.md
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [check, clear, selectAll]);

  return { ids, blockedReason, check, selectAll, clear, setOrder };
}
