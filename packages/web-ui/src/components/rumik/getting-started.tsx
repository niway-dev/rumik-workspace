import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { ArrowRight, Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

import { Button } from "../ui/button";
import { StoneProgress, type StoneState } from "./stone-progress";

/** One checklist row, already worded: the app passes its copy and what opening it does. */
export type GettingStartedRow = {
  id: string;
  label: string;
  note?: string;
  /** Where the row leads, shown in mono under the note (e.g. "Settings → Agents"). */
  where?: string;
  /** The verb on the open row's chip: "Open", "Practice", "Set up". */
  cta: string;
  done: boolean;
  skipped: boolean;
};

export type GettingStartedCopy = {
  title: string;
  /** The line under the title: what is left, or that everything is done. */
  headline: string;
  skippedBadge: string;
  hide: string;
  /** The stone mark's accessible name, e.g. "3 of 7 done". */
  markLabel: string;
};

export type GettingStartedCardProps = {
  copy: GettingStartedCopy;
  /** In display order. */
  rows: GettingStartedRow[];
  /**
   * The seven items in their fixed order, for the mark and the segments: the mark draws the same
   * stone for the same item whatever the display order is.
   */
  stones: Array<Pick<GettingStartedRow, "done" | "skipped">>;
  doneCount: number;
  total: number;
  onOpen: (id: string) => void;
  onHide: () => void;
};

const reduced = motion.reducedMotion;

const rise = stylex.keyframes({
  from: { opacity: 0, transform: "translateY(4px)" },
});

type RowState = Extract<StoneState, "done" | "skipped" | "todo">;

/** `done` ink, `skipped` dashed amber, open a faint line: the same reading as the mark. */
function stateOf(item: Pick<GettingStartedRow, "done" | "skipped">): RowState {
  if (item.done) return "done";
  return item.skipped ? "skipped" : "todo";
}

function Segments({
  stones,
  size,
}: {
  stones: GettingStartedCardProps["stones"];
  size: "sm" | "md";
}) {
  return (
    <span aria-hidden {...stylex.props(styles.segments, size === "md" && styles.segmentsMd)}>
      {stones.map((stone, index) => (
        <span
          key={index}
          {...stylex.props(
            styles.segment,
            size === "md" && styles.segmentMd,
            styles[stateOf(stone)],
          )}
        />
      ))}
    </span>
  );
}

/**
 * The Getting started card on Home: the stone mark, what is left, and one row per item. A row the
 * member skipped in setup is dashed amber with a badge; a done row is struck through and keeps no
 * call to action. Pure presentation: the app words the rows and decides what opening one does.
 */
export function GettingStartedCard(props: GettingStartedCardProps) {
  const { copy } = props;
  // The mark has nine stones: one per item, then the two that are always placed.
  const states: StoneState[] = [...props.stones.map(stateOf), "done", "done"];
  return (
    <section aria-label={copy.title} {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.head)}>
        <StoneProgress states={states} size={34} label={copy.markLabel} />
        <span {...stylex.props(styles.headText)}>
          <span {...stylex.props(styles.title)}>{copy.title}</span>
          <span {...stylex.props(styles.headline)}>{copy.headline}</span>
        </span>
        <span {...stylex.props(styles.headEnd)}>
          <span {...stylex.props(styles.count)}>
            {props.doneCount}
            <span {...stylex.props(styles.countTotal)}> / {props.total}</span>
          </span>
          <Segments stones={props.stones} size="md" />
          <Button variant="ghost" size="icon-sm" aria-label={copy.hide} onClick={props.onHide}>
            <X size={13} aria-hidden />
          </Button>
        </span>
      </div>
      <ul {...stylex.props(styles.list)}>
        {props.rows.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              data-item={row.id}
              data-state={stateOf(row)}
              onClick={() => props.onOpen(row.id)}
              {...stylex.props(styles.row)}
            >
              <span {...stylex.props(styles.indicator, styles[`ind_${stateOf(row)}`])}>
                {row.done ? <Check size={10} strokeWidth={2.6} aria-hidden /> : null}
              </span>
              <span {...stylex.props(styles.rowText)}>
                <span {...stylex.props(styles.labelLine)}>
                  <span {...stylex.props(styles.label, row.done && styles.labelDone)}>
                    {row.label}
                  </span>
                  {row.skipped && !row.done ? (
                    <span {...stylex.props(styles.badge)}>{copy.skippedBadge}</span>
                  ) : null}
                </span>
                {row.note === undefined ? null : (
                  <span {...stylex.props(styles.note)}>{row.note}</span>
                )}
                {row.where === undefined ? null : (
                  <span {...stylex.props(styles.where)}>{row.where}</span>
                )}
              </span>
              {row.done ? null : (
                <span {...stylex.props(styles.cta)}>
                  {row.cta}
                  <ArrowRight size={11} aria-hidden />
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What Home shows in the card's place once it is hidden. */
export function GettingStartedHidden({
  text,
  action,
  onShow,
}: {
  text: string;
  action: string;
  onShow: () => void;
}) {
  return (
    <div {...stylex.props(styles.hidden)}>
      {text}
      <Button variant="ghost" size="sm" style={styles.accentAction} onClick={onShow}>
        {action}
      </Button>
    </div>
  );
}

/**
 * The sidebar chip while the card is hidden and items are left: brings the card back. It sits at
 * the bottom of a flex column (the sidebar body) by its own top margin.
 */
export function GettingStartedChip({
  title,
  action,
  stones,
  doneCount,
  total,
  onShow,
}: {
  title: string;
  action: string;
  stones: GettingStartedCardProps["stones"];
  doneCount: number;
  total: number;
  onShow: () => void;
}) {
  return (
    <button type="button" onClick={onShow} {...stylex.props(styles.chip)}>
      <span {...stylex.props(styles.chipHead)}>
        <span {...stylex.props(styles.chipTitle)}>{title}</span>
        <span {...stylex.props(styles.chipCount)}>
          {doneCount}/{total}
        </span>
      </span>
      <Segments stones={stones} size="sm" />
      <span {...stylex.props(styles.chipAction)}>{action}</span>
    </button>
  );
}

export type CoachMarkProps = {
  /** "Tip 1 of 2": the caption and the group's accessible name. */
  step: string;
  title: string;
  body: ReactNode;
  primary: string;
  onPrimary: () => void;
  secondary?: string;
  onSecondary?: () => void;
  /** Where the card sits against its positioned parent; `top-end` points up at a button. */
  placement: "top-end" | "start";
};

/**
 * A small non-modal tip anchored inside a positioned parent. It never traps focus: the member can
 * keep working and the tip stays until they dismiss it.
 */
export function CoachMark(props: CoachMarkProps) {
  return (
    <div
      role="group"
      aria-label={props.step}
      {...stylex.props(
        styles.coach,
        props.placement === "top-end" ? styles.coachTopEnd : styles.coachStart,
      )}
    >
      {props.placement === "top-end" ? <span aria-hidden {...stylex.props(styles.arrow)} /> : null}
      <span {...stylex.props(styles.cap)}>{props.step}</span>
      <span {...stylex.props(styles.coachTitle)}>{props.title}</span>
      <span {...stylex.props(styles.coachBody)}>{props.body}</span>
      <span {...stylex.props(styles.coachActions)}>
        {props.secondary === undefined ? null : (
          <Button variant="ghost" size="sm" onClick={props.onSecondary}>
            {props.secondary}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={props.onPrimary}>
          {props.primary}
        </Button>
      </span>
    </div>
  );
}

/** An inline key or code token inside tip copy: `RMK-1`, `S`. */
export function CoachCode({ children }: { children: ReactNode }) {
  return <span {...stylex.props(styles.code)}>{children}</span>;
}

const styles = stylex.create({
  card: {
    display: "flex",
    flexDirection: "column",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: v5.line2,
    borderRadius: radii.card,
    backgroundColor: v5.surf,
    boxShadow: v5.sheen,
    color: v5.ink,
    fontSize: typeScale.ui,
    lineHeight: 1.5,
    animationName: { default: rise, [reduced]: "none" },
    animationDuration: "220ms",
    animationTimingFunction: motion.easeEnter,
  },
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "10px 16px",
    padding: "16px 18px 14px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: v5.line,
  },
  headText: {
    flex: "1 1 220px",
    display: "flex",
    flexDirection: "column",
    gap: 3,
    minWidth: 0,
  },
  title: { fontSize: typeScale.body, fontWeight: 600, letterSpacing: "-0.01em" },
  headline: { fontSize: typeScale.label, color: v5.ink2 },
  headEnd: { display: "flex", alignItems: "center", gap: 10 },
  count: { fontFamily: v5.fontMono, fontSize: typeScale.small, color: v5.ink },
  countTotal: { color: v5.ink3 },
  segments: {
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    gap: 3,
    width: "100%",
  },
  segmentsMd: { gridTemplateColumns: "repeat(7, 14px)", width: "auto" },
  segment: { height: 3, borderRadius: 2 },
  segmentMd: { height: 4 },
  done: { backgroundColor: v5.ink },
  skipped: { backgroundColor: v5.dline },
  todo: { backgroundColor: v5.line2 },
  list: {
    listStyle: "none",
    margin: 0,
    padding: 6,
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(340px, 100%), 1fr))",
    gap: "2px 10px",
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: 12,
    width: "100%",
    padding: 10,
    borderWidth: 0,
    borderRadius: radii.control,
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    textAlign: "left",
    color: v5.ink,
    font: "inherit",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": `2px solid ${v5Accent.acc}` },
    outlineOffset: -2,
  },
  indicator: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 20,
    height: 20,
    marginTop: 1,
    borderRadius: "50%",
    borderWidth: 1,
    borderStyle: "solid",
    color: v5.bg,
    boxSizing: "border-box",
  },
  ind_done: { backgroundColor: v5.ink, borderColor: v5.ink },
  ind_skipped: { backgroundColor: v5.dbadge, borderColor: v5.dline, borderStyle: "dashed" },
  ind_todo: { backgroundColor: "transparent", borderColor: v5.line2 },
  rowText: { flex: 1, display: "flex", flexDirection: "column", gap: 3, minWidth: 0 },
  labelLine: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 8px" },
  label: { fontWeight: 500 },
  labelDone: { color: v5.ink3, textDecoration: "line-through" },
  badge: {
    display: "inline-flex",
    alignItems: "center",
    height: 17,
    padding: "0 6px",
    borderRadius: radii.chip,
    backgroundColor: v5.dbadge,
    color: v5.dink,
    fontSize: typeScale.caption,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  note: { fontSize: typeScale.small, lineHeight: 1.45, color: v5.ink3 },
  where: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    color: v5.ink3,
    overflowWrap: "anywhere",
  },
  cta: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    height: 22,
    marginTop: 1,
    padding: "0 7px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: v5.line,
    borderRadius: radii.chip,
    backgroundColor: v5.chip,
    fontSize: typeScale.small,
    color: v5.ink,
    whiteSpace: "nowrap",
  },
  hidden: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px 12px",
    padding: "10px 14px",
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: v5.line2,
    borderRadius: radii.card,
    color: v5.ink2,
    fontSize: typeScale.label,
  },
  accentAction: { color: v5Accent.acc },
  chip: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: 7,
    marginTop: "auto",
    width: "100%",
    padding: 10,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: v5.line2, ":hover": v5.ink3 },
    borderRadius: radii.control,
    backgroundColor: v5.surf,
    textAlign: "left",
    color: v5.ink,
    font: "inherit",
    cursor: "pointer",
    boxSizing: "border-box",
    outline: { default: "none", ":focus-visible": `2px solid ${v5Accent.acc}` },
    outlineOffset: 2,
  },
  chipHead: { display: "flex", alignItems: "center", gap: 8, width: "100%" },
  chipTitle: { fontWeight: 500, fontSize: typeScale.label },
  chipCount: {
    marginLeft: "auto",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    color: v5.ink2,
  },
  chipAction: { fontSize: typeScale.small, color: v5.ink3 },
  coach: {
    position: "absolute",
    zIndex: layers.sticky,
    display: "flex",
    flexDirection: "column",
    gap: 10,
    padding: 14,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: v5.line2,
    borderRadius: radii.card,
    backgroundColor: v5.surf,
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    color: v5.ink,
    fontSize: typeScale.ui,
    lineHeight: 1.5,
    whiteSpace: "normal",
    textAlign: "left",
    animationName: { default: rise, [reduced]: "none" },
    animationDuration: "220ms",
    animationTimingFunction: motion.easeEnter,
  },
  coachTopEnd: { top: 40, right: 0, width: "min(290px, 80vw)" },
  coachStart: { top: 150, left: 14, width: 260 },
  arrow: {
    position: "absolute",
    top: -6,
    right: 30,
    width: 10,
    height: 10,
    transform: "rotate(45deg)",
    backgroundColor: v5.surf,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: v5.line2,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: v5.line2,
  },
  cap: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: v5.ink3,
  },
  coachTitle: { fontWeight: 600 },
  coachBody: { fontSize: typeScale.label, lineHeight: 1.5, color: v5.ink2 },
  coachActions: { display: "flex", gap: 8, justifyContent: "flex-end" },
  code: {
    display: "inline-flex",
    alignItems: "center",
    padding: "0 5px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: v5.line,
    borderRadius: radii.chip,
    backgroundColor: v5.chip,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    color: v5.ink,
  },
});
