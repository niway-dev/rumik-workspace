import * as stylex from "@stylexjs/stylex";
import { History, PanelRight, Pencil, Share2 } from "lucide-react";
import type { ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import {
  DocEditModeMenu,
  type DocDeleteControl,
  type DocEditModeControl,
  type DocSplitControl,
  type DocUndoPublishControl,
} from "./doc-edit-mode-menu";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  bar: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "12px",
    minHeight: "44px",
    paddingBlock: "6px",
    paddingInline: "16px",
  },
  crumbs: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    flex: "1 1 auto",
    fontSize: typeScale.label,
    gap: "6px",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  crumb: { overflow: "hidden", textOverflow: "ellipsis" },
  crumbCurrent: { color: v5.ink, fontWeight: 500 },
  crumbKey: { fontFamily: v5.fontMono, fontSize: typeScale.mono },
  tabsRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    minHeight: "40px",
    paddingBlock: "6px",
    paddingInline: "14px",
  },
  tabs: { alignItems: "center", display: "flex", gap: "2px" },
  tab: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    paddingBlock: "5px",
    paddingInline: "10px",
  },
  tabActive: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  tabCount: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    marginLeft: "6px",
  },
  spacer: { flex: "1 1 auto" },
  actions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "flex-end",
  },
  pill: {
    alignItems: "center",
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    gap: "5px",
    paddingBlock: "2px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  dot: { borderRadius: "50%", height: "6px", width: "6px" },
  dotLive: { backgroundColor: v5.live },
  dotIdle: { backgroundColor: v5.ink3 },
  privatePill: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    color: v5.dink,
    fontWeight: 600,
  },
});

export type DocsTab = "editor" | "table" | "conflicts";

export type DocsHeaderBarProps = {
  /**
   * The path to the open doc, last item current: `["RMK", "Docs", "Specs", "DOC-11"]`. A `key`
   * crumb is drawn in mono; see `docsBreadcrumb`.
   */
  breadcrumb: string[];
  tab: DocsTab;
  onTabChange(tab: DocsTab): void;
  /** Offline conflicts waiting for a decision; the tab shows only when above zero. */
  conflictCount?: number;
  /** The body revision of the open doc: `r12`. Absent when no doc is open. */
  revision?: number | null;
  /** The sync state badge: `Online`, `Offline`, `HOT · Convex OT · 2 editing`. */
  sync?: { label: string; live?: boolean };
  /** Edits the member has made that are not published yet; the badge shows only above zero. */
  editCount?: number;
  /** Shows the review tab with this text even when no conflict is left (an agent's proposal). */
  conflictsLabel?: string;
  /** The open doc is a private draft (`user:` scope): show that only the member can see it. */
  privateDraft?: boolean;
  /** How edits of a shared doc reach other people. Absent for a private doc. */
  editMode?: DocEditModeControl;
  /** "Split into documents" for the open doc. */
  split?: DocSplitControl;
  /** Takes the publish of the open doc back, while it can be. */
  undoPublish?: DocUndoPublishControl;
  /** Delete, last in the document options. */
  remove?: DocDeleteControl;
  /** In publish mode, where the member's typed text is. */
  draftStatus?: "saving" | "saved" | null;
  onShare?(): void;
  shareDisabled?: boolean;
  /** `Publish`, or `Unpublish`-style text when the host wants it. */
  publishLabel?: string;
  onPublish?(): void;
  publishDisabled?: boolean;
  inspectorOpen: boolean;
  onToggleInspector(): void;
  /** The toggle of the document's timeline; absent when no document is open. */
  timeline?: { label: string; open: boolean; onToggle(): void };
  /** Rendered next to the Share button: the share popover's panel anchors here. */
  sharePanel?: ReactNode;
};

/**
 * Two rows: the breadcrumb with the revision and sync badges, `New doc`, `Share` and the inspector
 * toggle; then the view tabs with the edit count and `Publish` on the right.
 */
export function DocsHeaderBar({
  breadcrumb,
  tab,
  onTabChange,
  conflictCount = 0,
  revision,
  sync,
  editCount = 0,
  conflictsLabel,
  privateDraft = false,
  editMode,
  split,
  undoPublish,
  remove,
  draftStatus,
  onShare,
  shareDisabled = false,
  publishLabel,
  onPublish,
  publishDisabled = false,
  inspectorOpen,
  onToggleInspector,
  timeline,
  sharePanel,
}: DocsHeaderBarProps) {
  const copy = useUiCopy().docs.header;
  const tabs: { id: DocsTab; label: string; count?: number }[] = [
    { id: "editor", label: copy.editor },
    { id: "table", label: copy.table },
    ...(conflictsLabel !== undefined
      ? [{ id: "conflicts" as const, label: conflictsLabel }]
      : conflictCount > 0
        ? [{ id: "conflicts" as const, label: copy.conflict, count: conflictCount }]
        : []),
  ];
  return (
    <>
      <header {...stylex.props(styles.bar)}>
        <nav aria-label={copy.breadcrumb} {...stylex.props(styles.crumbs)}>
          {breadcrumb.map((crumb, index) => {
            const current = index === breadcrumb.length - 1;
            const isKey = current && /^[A-Z]+-\d+$/.test(crumb);
            return (
              <span key={`${crumb}:${index}`} {...stylex.props(styles.crumb)}>
                {index > 0 ? <span aria-hidden> / </span> : null}
                <span
                  aria-current={current ? "page" : undefined}
                  {...stylex.props(current && styles.crumbCurrent, isKey && styles.crumbKey)}
                >
                  {crumb}
                </span>
              </span>
            );
          })}
        </nav>
        <div {...stylex.props(styles.actions)}>
          {privateDraft ? (
            <span title={copy.privateTitle} {...stylex.props(styles.pill, styles.privatePill)}>
              {copy.privateDraft}
            </span>
          ) : null}
          {editMode?.mode === "publish" ? (
            <span title={copy.howShared} {...stylex.props(styles.pill)}>
              {copy.publishWhenReady}
            </span>
          ) : null}
          {draftStatus == null ? null : (
            <span role="status" {...stylex.props(styles.pill)}>
              {draftStatus === "saving" ? copy.saving : copy.saved}
            </span>
          )}
          {revision == null ? null : (
            <span title={copy.bodyRevision} {...stylex.props(styles.pill)}>
              r{revision}
            </span>
          )}
          {sync === undefined ? null : (
            <span title={copy.sync} {...stylex.props(styles.pill)}>
              <span
                aria-hidden
                {...stylex.props(styles.dot, sync.live === true ? styles.dotLive : styles.dotIdle)}
              />
              {sync.label}
            </span>
          )}
          {onShare === undefined ? null : (
            <Button size="sm" variant="outline" disabled={shareDisabled} onClick={onShare}>
              <Share2 size={13} aria-hidden />
              {copy.share}
            </Button>
          )}
          {sharePanel}
          {editMode === undefined &&
          split === undefined &&
          undoPublish === undefined &&
          remove === undefined ? null : (
            <DocEditModeMenu
              {...(editMode === undefined ? {} : { editMode })}
              {...(split === undefined ? {} : { split })}
              {...(undoPublish === undefined ? {} : { undoPublish })}
              {...(remove === undefined ? {} : { remove })}
            />
          )}
          {timeline === undefined ? null : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={timeline.label}
              title={timeline.label}
              aria-pressed={timeline.open}
              onClick={timeline.onToggle}
            >
              <History size={14} aria-hidden />
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={copy.inspector}
            title={copy.inspector}
            aria-pressed={inspectorOpen}
            onClick={onToggleInspector}
          >
            <PanelRight size={14} aria-hidden />
          </Button>
        </div>
      </header>
      <div {...stylex.props(styles.tabsRow)}>
        <div role="tablist" aria-label={copy.docsView} {...stylex.props(styles.tabs)}>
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
              {entry.count === undefined ? null : (
                <span {...stylex.props(styles.tabCount)}>{entry.count}</span>
              )}
            </button>
          ))}
        </div>
        <span {...stylex.props(styles.spacer)} />
        {editCount > 0 ? (
          <span {...stylex.props(styles.pill)}>
            <Pencil size={10} aria-hidden />
            {copy.edits({ count: editCount })}
          </span>
        ) : null}
        {onPublish === undefined ? null : (
          <Button size="sm" disabled={publishDisabled} onClick={onPublish}>
            {publishLabel ?? copy.publish}
          </Button>
        )}
      </div>
    </>
  );
}
