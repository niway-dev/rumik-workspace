import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Link2,
  Maximize2,
  Minimize2,
  PanelRight,
  SquareSquare,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";
import { usePeekLayout } from "../../lib/peek-layout-preference";
import { Button } from "../ui/button";

const styles = stylex.create({
  head: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexShrink: 0,
    gap: "6px",
    height: "44px",
    paddingInline: "12px 8px",
  },
  grow: { flex: 1 },
  position: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    fontVariantNumeric: "tabular-nums",
  },
  openFull: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    height: "28px",
    justifyContent: "center",
    padding: 0,
    width: "28px",
  },
  fullPage: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    color: v5.ink,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    height: "28px",
    paddingInline: "8px",
    textDecoration: "none",
    whiteSpace: "nowrap",
  },
  fullPageOn: { backgroundColor: v5.hov },
  // The design's two-icon segmented control (v7 `Main`): side peek and centered modal.
  modes: {
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "inline-flex",
    gap: "2px",
    padding: "2px",
  },
  mode: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "22px",
    justifyContent: "center",
    padding: 0,
    width: "26px",
  },
  modeOn: { backgroundColor: v5.hov, color: v5.ink },
});

export type IssuePeekHeaderProps = {
  /** Where the issue sits among the ones the list or board shows (zero-based `index`); `null` hides the stepper. */
  position: { index: number; total: number } | null;
  /** Steps to the issue above; absent when there is none. */
  onPrevious?(): void;
  /** Steps to the issue below; absent when there is none. */
  onNext?(): void;
  /**
   * Hides the layout controls (Full page, side, modal). They switch the device-wide peek layout
   * (`usePeekLayout`), which `IssuesScreenLayout.Content` reads to place the peek.
   */
  hideLayoutControls?: boolean;
  /** Opens the issue on its full team page; absent when the peek already is on that page. */
  onOpenFull?(): void;
  onCopyLink?(): void;
  onClose(): void;
  /** Extra controls before Close (the "…" menu). */
  children?: ReactNode;
};

/**
 * The top bar of the issue peek (v7 `Main`): Full page, the side/modal control, the `n / m` position with previous and next
 * (`K` and `J` on the web), copy link, the "…" menu, close. Every part but Close is optional, so a
 * peek without a full-page route, a list position or a link to copy shows only what it can do.
 */
export function IssuePeekHeader({
  position,
  onPrevious,
  onNext,
  hideLayoutControls = false,
  onOpenFull,
  onCopyLink,
  onClose,
  children,
}: IssuePeekHeaderProps) {
  const copy = useUiCopy().issues.peekUi;
  return (
    <div {...stylex.props(styles.head)}>
      {hideLayoutControls ? null : <LayoutControls />}
      {onOpenFull === undefined ? null : (
        <button
          type="button"
          aria-label={copy.openFull}
          title={copy.openFull}
          onClick={onOpenFull}
          {...stylex.props(styles.openFull)}
        >
          <ExternalLink size={14} aria-hidden />
        </button>
      )}
      <span {...stylex.props(styles.grow)} />
      {position === null ? null : (
        <span aria-label={copy.position} {...stylex.props(styles.position)}>
          {position.index + 1} / {position.total}
        </span>
      )}
      {position === null ? null : (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copy.previous}
            title={copy.previousKey}
            disabled={onPrevious === undefined}
            onClick={onPrevious}
          >
            <ChevronUp size={16} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copy.next}
            title={copy.nextKey}
            disabled={onNext === undefined}
            onClick={onNext}
          >
            <ChevronDown size={16} aria-hidden />
          </Button>
        </>
      )}
      {onCopyLink === undefined ? null : (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={copy.copyLink}
          title={copy.copyLink}
          onClick={onCopyLink}
        >
          <Link2 size={16} aria-hidden />
        </Button>
      )}
      {children}
      <Button variant="ghost" size="icon-sm" aria-label={copy.close} onClick={onClose}>
        <X size={16} aria-hidden />
      </Button>
    </div>
  );
}

/** Full page (from full, the same button says Exit full page and goes back to the side peek) and the side/modal pair. */
function LayoutControls() {
  const [layout, setLayout] = usePeekLayout();
  const full = layout === "full";
  const copy = useUiCopy().issues.peekUi;
  return (
    <>
      <button
        type="button"
        // The label carries the state ("Exit full page" while full), so no aria-pressed: a
        // pressed "Exit full page" would read as the opposite state.
        title={full ? copy.exitFullPage : copy.fullPage}
        onClick={() => setLayout(full ? "side" : "full")}
        {...stylex.props(styles.fullPage, full && styles.fullPageOn)}
      >
        {full ? <Minimize2 size={13} aria-hidden /> : <Maximize2 size={13} aria-hidden />}
        {full ? copy.exitFullPage : copy.fullPage}
      </button>
      <div role="group" aria-label={copy.openAs} {...stylex.props(styles.modes)}>
        <button
          type="button"
          aria-label={copy.sidePeek}
          aria-pressed={layout === "side"}
          title={copy.sidePeek}
          onClick={() => setLayout("side")}
          {...stylex.props(styles.mode, layout === "side" && styles.modeOn)}
        >
          <PanelRight size={13} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={copy.centerModal}
          aria-pressed={layout === "modal"}
          title={copy.centerModal}
          onClick={() => setLayout("modal")}
          {...stylex.props(styles.mode, layout === "modal" && styles.modeOn)}
        >
          <SquareSquare size={13} aria-hidden />
        </button>
      </div>
    </>
  );
}
