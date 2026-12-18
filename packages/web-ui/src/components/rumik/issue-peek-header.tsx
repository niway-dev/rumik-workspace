import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Link2,
  Maximize2,
  PanelRight,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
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
    fontSize: "11px",
    fontVariantNumeric: "tabular-nums",
  },
  fullPage: {
    alignItems: "center",
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "12.5px",
    gap: "6px",
    height: "28px",
    paddingInline: "8px",
    textDecoration: "none",
    whiteSpace: "nowrap",
  },
  // The design's two-icon segmented control: split (this peek, pressed) and full (the full page).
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
    borderRadius: "5px",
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
  /** Where the full page of the issue lives; the button is absent when the app has no such route. */
  fullPageHref?: string;
  /**
   * Opens the issue's full page from the split/full control. The control shows only when the app
   * passes this handler, so a peek without a full-page route has no control.
   */
  onOpenFullPage?(): void;
  onCopyLink?(): void;
  onClose(): void;
  /** Extra controls before Close (the "…" menu). */
  children?: ReactNode;
};

/**
 * The top bar of the issue peek (v5 `Main`): Full page, the split/full control, the `n / m` position with previous and next
 * (`K` and `J` on the web), copy link, the "…" menu, close. Every part but Close is optional, so a
 * peek without a full-page route, a list position or a link to copy shows only what it can do.
 */
export function IssuePeekHeader({
  position,
  onPrevious,
  onNext,
  fullPageHref,
  onOpenFullPage,
  onCopyLink,
  onClose,
  children,
}: IssuePeekHeaderProps) {
  return (
    <div {...stylex.props(styles.head)}>
      {fullPageHref === undefined ? null : (
        <a href={fullPageHref} {...stylex.props(styles.fullPage)}>
          <ExternalLink size={13} aria-hidden />
          Full page
        </a>
      )}
      <span {...stylex.props(styles.grow)} />
      {onOpenFullPage === undefined ? null : (
        <div role="group" aria-label="Open as" {...stylex.props(styles.modes)}>
          <button
            type="button"
            aria-label="Split peek"
            aria-pressed="true"
            title="Split peek"
            {...stylex.props(styles.mode, styles.modeOn)}
          >
            <PanelRight size={13} aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Full page"
            aria-pressed="false"
            title="Open full page"
            onClick={onOpenFullPage}
            {...stylex.props(styles.mode)}
          >
            <Maximize2 size={13} aria-hidden />
          </button>
        </div>
      )}
      {position === null ? null : (
        <span aria-label="Position in the list" {...stylex.props(styles.position)}>
          {position.index + 1} / {position.total}
        </span>
      )}
      {position === null ? null : (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Previous issue"
            title="Previous issue (K)"
            disabled={onPrevious === undefined}
            onClick={onPrevious}
          >
            <ChevronUp size={16} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Next issue"
            title="Next issue (J)"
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
          aria-label="Copy link"
          title="Copy link"
          onClick={onCopyLink}
        >
          <Link2 size={16} aria-hidden />
        </Button>
      )}
      {children}
      <Button variant="ghost" size="icon-sm" aria-label="Close peek" onClick={onClose}>
        <X size={16} aria-hidden />
      </Button>
    </div>
  );
}
