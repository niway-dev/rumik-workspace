import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";
import type { ReactNode, Ref } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { StatusGlyph } from "../status-glyph";
import type { BoardStatus } from "./board-model";

const styles = stylex.create({
  column: {
    backgroundColor: v5.col,
    borderColor: "transparent",
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "1 1 244px",
    flexDirection: "column",
    gap: "8px",
    maxWidth: "320px",
    minWidth: "244px",
    padding: "6px",
  },
  target: { backgroundColor: v5.hov, borderColor: v5.line2 },
  header: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    gap: "8px",
    height: "30px",
    paddingLeft: "8px",
    paddingRight: "2px",
  },
  name: { fontWeight: 600 },
  // An empty column is a 40px strip: glyph, count and the name written vertically (design README 5.1).
  rail: {
    alignItems: "center",
    backgroundColor: v5.col,
    flex: "0 0 40px",
    gap: "10px",
    maxWidth: "40px",
    minWidth: "40px",
    paddingBottom: "12px",
    paddingTop: "12px",
    width: "40px",
  },
  railName: { color: v5.ink2, fontWeight: 500, writingMode: "vertical-rl" },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  draftCount: { color: v5.dink, fontFamily: v5.fontMono, fontSize: "11px" },
  add: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "28px",
    justifyContent: "center",
    marginLeft: "auto",
    width: "28px",
  },
  cards: { display: "flex", flexDirection: "column", gap: "8px", minHeight: "24px" },
  line: {
    backgroundColor: v5Accent.acc,
    borderRadius: "1px",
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
  onAdd?: () => void;
  children: ReactNode;
};

/**
 * One status: its header with count and `+`, and the stack of cards. An empty column is drawn as a
 * narrow strip, but it stays the same drop target, so a card can still be dropped into it.
 */
export function BoardColumn({ status, count, drafts, target, columnRef, onAdd, children }: Props) {
  const specReview = status.name === "Spec Review";
  if (count === 0) {
    return (
      <section
        ref={columnRef}
        data-board-column={status.id}
        aria-label={status.name}
        {...stylex.props(styles.rail, target && styles.target)}
      >
        <StatusGlyph category={status.category} label={status.name} specReview={specReview} />
        <span {...stylex.props(styles.count)}>{count}</span>
        <span {...stylex.props(styles.railName)}>{status.name}</span>
        {children}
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
        <StatusGlyph category={status.category} label={status.name} specReview={specReview} />
        <span {...stylex.props(styles.name)}>{status.name}</span>
        <span {...stylex.props(styles.count)}>{count}</span>
        {drafts > 0 ? <span {...stylex.props(styles.draftCount)}>+{drafts} draft</span> : null}
        {onAdd === undefined ? null : (
          <button
            type="button"
            aria-label={`Add issue to ${status.name}`}
            onClick={onAdd}
            {...stylex.props(styles.add)}
          >
            <Plus size={14} aria-hidden />
          </button>
        )}
      </div>
      <div {...stylex.props(styles.cards)}>{children}</div>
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
