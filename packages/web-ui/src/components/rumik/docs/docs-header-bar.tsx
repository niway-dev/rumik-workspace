import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Keys } from "../command-menu";

const styles = stylex.create({
  bar: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    gap: "12px",
    justifyContent: "space-between",
    minHeight: "44px",
    paddingInline: "16px",
  },
  crumbs: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    fontSize: "12.5px",
    gap: "6px",
    minWidth: 0,
  },
  crumbCurrent: { color: v5.ink, fontWeight: 500 },
  tabs: { alignItems: "center", display: "flex", gap: "2px" },
  tab: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    paddingBlock: "5px",
    paddingInline: "10px",
  },
  tabActive: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  actions: { alignItems: "center", display: "flex", gap: "8px" },
  pill: {
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    paddingBlock: "2px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
});

export type DocsTab = "editor" | "table" | "conflicts";

export type DocsHeaderBarProps = {
  /** The path to the open doc, last item current: `["Workspace", "Handbook", "Onboarding"]`. */
  breadcrumb: string[];
  tab: DocsTab;
  onTabChange(tab: DocsTab): void;
  /** Offline conflicts waiting for a decision; the tab shows only when above zero. */
  conflictCount?: number;
  /** The save mode, e.g. `Confluence · rev 4`. */
  modePill?: string;
  onShare?(): void;
  shareDisabled?: boolean;
  /** `Publish`, or `Unpublish`-style text when the host wants it. */
  publishLabel?: string;
  onPublish?(): void;
  publishDisabled?: boolean;
  /** `New doc` with its key hint; the docs screens always pass it (the command does the rest). */
  onNewDoc?(): void;
  inspectorOpen: boolean;
  onToggleInspector(): void;
  /** Rendered next to the Share button: the share popover's panel anchors here. */
  sharePanel?: ReactNode;
};

/** Breadcrumb, view tabs, mode pill and the doc actions (`New doc`, `Share`, `Publish`, `Inspector`). */
export function DocsHeaderBar({
  breadcrumb,
  tab,
  onTabChange,
  conflictCount = 0,
  modePill,
  onShare,
  shareDisabled = false,
  publishLabel = "Publish",
  onPublish,
  publishDisabled = false,
  onNewDoc,
  inspectorOpen,
  onToggleInspector,
  sharePanel,
}: DocsHeaderBarProps) {
  const tabs: { id: DocsTab; label: string }[] = [
    { id: "editor", label: "Editor" },
    { id: "table", label: "Table" },
    ...(conflictCount > 0
      ? [{ id: "conflicts" as const, label: `Offline Conflict (${conflictCount})` }]
      : []),
  ];
  return (
    <header {...stylex.props(styles.bar)}>
      <nav aria-label="Breadcrumb" {...stylex.props(styles.crumbs)}>
        {breadcrumb.map((crumb, index) => {
          const current = index === breadcrumb.length - 1;
          return (
            <span key={`${crumb}:${index}`}>
              {index > 0 ? <span aria-hidden> / </span> : null}
              <span
                aria-current={current ? "page" : undefined}
                {...stylex.props(current && styles.crumbCurrent)}
              >
                {crumb}
              </span>
            </span>
          );
        })}
      </nav>
      <div role="tablist" aria-label="Docs view" {...stylex.props(styles.tabs)}>
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={tab === entry.id}
            {...stylex.props(styles.tab, tab === entry.id && styles.tabActive)}
            onClick={() => onTabChange(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div {...stylex.props(styles.actions)}>
        {onNewDoc === undefined ? null : (
          <Button size="sm" onClick={onNewDoc} aria-keyshortcuts="C">
            New doc
            <Keys keys={["C"]} />
          </Button>
        )}
        {modePill === undefined ? null : <span {...stylex.props(styles.pill)}>{modePill}</span>}
        {onShare === undefined ? null : (
          <Button size="sm" variant="outline" disabled={shareDisabled} onClick={onShare}>
            Share
          </Button>
        )}
        {sharePanel}
        {onPublish === undefined ? null : (
          <Button size="sm" disabled={publishDisabled} onClick={onPublish}>
            {publishLabel}
          </Button>
        )}
        <Button size="sm" variant="ghost" aria-pressed={inspectorOpen} onClick={onToggleInspector}>
          Inspector
        </Button>
      </div>
    </header>
  );
}
