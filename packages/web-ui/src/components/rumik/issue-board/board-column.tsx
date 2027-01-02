import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";
import { useRef, type ReactNode, type Ref } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { StatusGlyph } from "../status-glyph";
import { useUiCopy } from "../../../lib/copy/context";
import type { BoardStatus } from "./board-model";
import { CardWindowContext, useCardWindow } from "./card-window";

const styles = stylex.create({
  column: {
    backgroundColor: v5.col,
    borderColor: "transparent",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "1 1 244px",
    flexDirection: "column",
    gap: "8px",
    // As tall as its cards, up to the board: past that the cards scroll inside it.
    maxHeight: "100%",
    maxWidth: "320px",
    minWidth: "244px",
    padding: "6px",
  },
  target: { backgroundColor: v5.hov, borderColor: v5.line2 },
  header: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    flexShrink: 0,
    fontSize: typeScale.ui,
    gap: "8px",
    height: "32px",
    paddingLeft: "8px",
    paddingRight: "2px",
  },
  name: { fontWeight: 500 },
  // The column title, as a button: it collapses the column (the header has no chevron).
  title: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    height: "100%",
    minWidth: 0,
    padding: 0,
    textAlign: "left",
  },
  // A strip is a 40px column: glyph, count and the name written vertically (design README 5.1).
  rail: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: "transparent",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 40px",
    flexDirection: "column",
    gap: "10px",
    maxHeight: "100%",
    maxWidth: "40px",
    minWidth: "40px",
    overflow: "hidden",
    paddingBottom: "12px",
    paddingTop: "12px",
    width: "40px",
  },
  // The strip's expand control fills the strip below its `+`: a click anywhere on it opens the column.
  railToggle: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    fontFamily: "inherit",
    gap: "10px",
    paddingBlock: "4px",
    width: "100%",
  },
  railName: { color: v5.ink2, fontWeight: 500, writingMode: "vertical-rl" },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  add: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    height: "28px",
    justifyContent: "center",
    marginLeft: "auto",
    width: "28px",
  },
  // The column's own scroller, under a header that stays put. The padding (taken back by the margin)
  // leaves room for the focus ring, the selected frame and the insertion line, which it would clip.
  cards: {
    display: "flex",
    flex: "0 1 auto",
    flexDirection: "column",
    gap: "8px",
    margin: "-6px",
    minHeight: "36px",
    overflowX: "hidden",
    overflowY: "auto",
    overscrollBehaviorY: "contain",
    padding: "6px",
  },
  line: {
    backgroundColor: v5Accent.acc,
    borderRadius: "1px",
    flexShrink: 0,
    height: "2px",
    marginBlock: "-5px",
    position: "relative",
  },
  dot: {
    backgroundColor: v5Accent.acc,
    borderRadius: "50%",
    height: "6px",
    left: "-1px",
    position: "absolute",
    top: "-2px",
    width: "6px",
  },
});

type Props = {
  status: BoardStatus;
  count: number;
  drafts: number;
  /** The column a drag would drop into: lighter fill and a stronger border. */
  target: boolean;
  columnRef: Ref<HTMLElement>;
  /** Drawn as a strip (no cards): the strip expands on click, a full column collapses by its title button. */
  strip: boolean;
  onToggle(): void;
  onAdd?: () => void;
  /** The cards and the insertion line; not rendered for a strip. */
  children: ReactNode;
};

/**
 * One status: its header with count, `+` and the title button that collapses it, and the stack of cards. A strip is the
 * same column folded to 40px: it keeps its `+` and stays a drop target, so a card can still be
 * dropped on it, and a click on it opens the full column.
 */
export function BoardColumn({
  status,
  count,
  drafts,
  target,
  columnRef,
  strip,
  onToggle,
  onAdd,
  children,
}: Props) {
  const copy = useUiCopy().issues.board;
  const list = useUiCopy().issues.list;
  const specReview = status.name === "Spec Review";
  const scroller = useRef<HTMLDivElement>(null);
  const cardWindow = useCardWindow(count + drafts, strip, scroller);
  const addButton =
    onAdd === undefined ? null : (
      <button
        type="button"
        aria-label={list.addTo({ name: status.name })}
        onClick={onAdd}
        {...stylex.props(styles.add)}
      >
        <Plus size={14} aria-hidden />
      </button>
    );
  if (strip) {
    return (
      <section
        ref={columnRef}
        data-board-column={status.id}
        aria-label={status.name}
        {...stylex.props(styles.rail, target && styles.target)}
      >
        {addButton}
        <button
          type="button"
          aria-label={copy.expandColumn({ name: status.name })}
          aria-expanded={false}
          onClick={onToggle}
          {...stylex.props(styles.railToggle)}
        >
          <StatusGlyph category={status.category} label={status.name} specReview={specReview} />
          <span {...stylex.props(styles.count)}>{count}</span>
          <span {...stylex.props(styles.railName)}>{status.name}</span>
        </button>
      </section>
    );
  }
  return (
    <section
      ref={columnRef}
      data-board-column={status.id}
      aria-label={status.name}
      {...stylex.props(styles.column, target && styles.target)}
    >
      <div {...stylex.props(styles.header)}>
        {/* The title is the collapse control: no chevron at rest, and it stays a keyboard button. */}
        <button
          type="button"
          aria-label={copy.collapseColumn({ name: status.name })}
          aria-expanded
          onClick={onToggle}
          {...stylex.props(styles.title)}
        >
          <StatusGlyph category={status.category} label={status.name} specReview={specReview} />
          <span {...stylex.props(styles.name)}>{status.name}</span>
          <span {...stylex.props(styles.count)}>{count}</span>
          {drafts > 0 ? <span {...stylex.props(styles.draftCount)}>+{drafts} draft</span> : null}
        </button>
        {addButton}
      </div>
      <div ref={scroller} data-board-cards {...stylex.props(styles.cards)}>
        <CardWindowContext value={cardWindow}>{children}</CardWindowContext>
      </div>
    </section>
  );
}

/** The 2px accent line, with a 6px dot at its left, where a dropped card would land. */
export function InsertionLine() {
  return (
    <div data-board-insertion aria-hidden {...stylex.props(styles.line)}>
      <span {...stylex.props(styles.dot)} />
    </div>
  );
}
