import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  createShortcutMatcher,
  currentOs,
  isMenuOrLiftedOpen,
  isOverlayOpen,
  isShortcutSuppressed,
  isTypingTarget,
  resolveShortcut,
  type ShortcutApp,
  type ShortcutOs,
} from "../../lib/shortcuts";
import { useUiCopy } from "../../lib/copy/context";
import type { IssueActionsMenuProps } from "./issue-actions-menu";
import {
  ISSUE_PROPERTY_SHORTCUTS,
  issuePropertyEntry,
  type IssueProperties,
  type IssuePropertyKey,
} from "./issue-property-menu";
import { issueElement } from "./issues-screen-layout";
import { BULK_PROPERTY_ATTRIBUTE, RowAnchoredMenu, type MenuChoiceEntry } from "./row-menu";

export { BULK_PROPERTY_ATTRIBUTE };

export function bulkPropertyElement(property: IssuePropertyKey): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${BULK_PROPERTY_ATTRIBUTE}="${property}"]`);
}

const PROPERTY_OF_SHORTCUT = new Map<string, IssuePropertyKey>(
  (Object.keys(ISSUE_PROPERTY_SHORTCUTS) as IssuePropertyKey[]).map((key) => [
    resolveShortcut(ISSUE_PROPERTY_SHORTCUTS[key]).id,
    key,
  ]),
);

type FocusedIssue = { id: string; kind: "row" | "card" };

function focusedIssueInDom(): FocusedIssue | null {
  const active = document.activeElement;
  if (!(active instanceof Element)) return null;
  const row = active.closest("[data-issue-row]");
  if (row !== null) {
    const id = row.getAttribute("data-issue-row");
    return id === null ? null : { id, kind: "row" };
  }
  const card = active.closest("[data-board-card]");
  if (card !== null) {
    const id = card.getAttribute("data-board-card");
    return id === null ? null : { id, kind: "card" };
  }
  return null;
}

export type IssuePropertyShortcutsOptions = {
  app?: ShortcutApp;
  os?: ShortcutOs;
  enabled: boolean;
  blocked?: boolean;
  selectedCount: number;
  selectedIds?: ReadonlySet<string>;
  selectionProperties?: () => IssueProperties | null;
  actionsOf?: (issueId: string) => IssueActionsMenuProps | null;
  focusedKinds?: readonly ("row" | "card")[];
};

type OpenPropertyMenu = {
  label: string;
  entry: MenuChoiceEntry;
  anchor: () => HTMLElement | null;
  selectionKey: string | null;
};

function selectionKeyOf(
  options: Pick<IssuePropertyShortcutsOptions, "selectedIds" | "selectedCount">,
) {
  if (options.selectedIds !== undefined) return [...options.selectedIds].sort().join("\n");
  return options.selectedCount > 0 ? `count:${options.selectedCount}` : null;
}

/** Opens one anchored property menu for the selection, or the focused row or card; see docs/features/issues.md (Property shortcuts). */
export function useIssuePropertyShortcuts(options: IssuePropertyShortcutsOptions): ReactNode {
  const latest = useRef(options);
  latest.current = options;
  const copy = useUiCopy().issues.peek;
  const copyRef = useRef(copy);
  copyRef.current = copy;
  const [menu, setMenu] = useState<OpenPropertyMenu | null>(null);
  const menuRef = useRef(menu);
  menuRef.current = menu;

  const app = options.app ?? "web";
  const os = options.os ?? currentOs();
  const { enabled, blocked, selectedCount, selectedIds } = options;

  useEffect(() => {
    if (menu === null) return;
    const current = latest.current;
    if (!current.enabled || current.blocked === true) {
      setMenu(null);
      return;
    }
    if (menu.selectionKey !== null) {
      const key = selectionKeyOf(current);
      if (key === null || key !== menu.selectionKey) setMenu(null);
    }
  }, [menu, enabled, blocked, selectedCount, selectedIds]);

  useEffect(() => {
    const matcher = createShortcutMatcher({ app, os });
    const onKey = (event: KeyboardEvent) => {
      const current = latest.current;
      if (!current.enabled || current.blocked === true || menuRef.current !== null) return;
      if (event.defaultPrevented) return;
      if (isTypingTarget(event.target) || isShortcutSuppressed(event, document, true)) return;
      if (isOverlayOpen(document) || isMenuOrLiftedOpen(document)) return;
      const shorterId = matcher.match(event);
      if (shorterId === null) return;
      const property = PROPERTY_OF_SHORTCUT.get(shorterId);
      if (property === undefined) return;

      const focused = focusedIssueInDom();
      let entry: MenuChoiceEntry | null;
      let anchor: () => HTMLElement | null;
      if (current.selectedCount > 0) {
        const properties = current.selectionProperties?.() ?? null;
        if (properties === null) return;
        entry = issuePropertyEntry(properties, property, copyRef.current, null);
        const focusedId = focused?.id ?? null;
        anchor =
          focusedId === null
            ? () => bulkPropertyElement(property)
            : () => issueElement(document.body, focusedId);
      } else {
        if (focused === null) return;
        if (!(current.focusedKinds ?? ["row", "card"]).includes(focused.kind)) return;
        const actions = current.actionsOf?.(focused.id) ?? null;
        if (actions === null || actions.propertiesBlock != null) return;
        entry = issuePropertyEntry(
          actions.properties ?? {},
          property,
          copyRef.current,
          actions.propertiesBlock,
        );
        anchor = () => issueElement(document.body, focused.id);
      }
      if (entry === null || entry.disabled === true) return;
      event.preventDefault();
      setMenu({
        label: entry.label,
        entry,
        anchor,
        selectionKey: current.selectedCount > 0 ? selectionKeyOf(current) : null,
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app, os]);

  if (menu === null) return null;
  return (
    <RowAnchoredMenu
      label={menu.label}
      entry={menu.entry}
      anchor={menu.anchor}
      onClose={() => setMenu(null)}
    />
  );
}
