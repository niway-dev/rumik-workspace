import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import type { MouseEvent, KeyboardEvent, PointerEvent, ReactNode } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { IssueCard } from "../issue-card";
import { labelOf, type BoardCardItem } from "./board-model";

const styles = stylex.create({
  wrap: {
    borderRadius: radii.card,
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    userSelect: "none",
  },
  // The whole card opens the issue, so all of it shows the hand, not only the title.
  clickable: { cursor: "pointer" },
  lifted: { boxShadow: v5.shadow, transform: "scale(1.02)" },
  flash: { boxShadow: `0 0 0 2px ${v5Accent.acc}` },
  placeholder: {
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    opacity: 0.7,
  },
  ghost: {
    boxShadow: v5.shadow,
    opacity: 0.96,
    pointerEvents: "none",
    position: "fixed",
    transform: "scale(1.02)",
    zIndex: 50,
  },
});

type Props = {
  item: BoardCardItem;
  selected: boolean;
  /** The one card in the tab order. */
  roving: boolean;
  /** Lifted from the keyboard: the card shows the lift but stays where it was. */
  lifted: boolean;
  /** The card that was just moved; it flashes once. */
  flash: boolean;
  /** A pointer drag holds this card: its slot shows a dashed placeholder. */
  placeholderHeight: number | null;
  describedBy: string;
  onOpen(event?: MouseEvent<HTMLElement>): void;
  onAuxClick?(event: MouseEvent<HTMLElement>): void;
  onPointerDown(event: PointerEvent<HTMLDivElement>): void;
  onKeyDown(event: KeyboardEvent<HTMLDivElement>): void;
  onContextMenu(event: MouseEvent<HTMLDivElement>): void;
  onFocus(): void;
  onBlur(): void;
};

/** Everything `IssueCard` draws, plus the handles the board needs to find, focus and drag it. */
export function BoardCard({
  item,
  selected,
  roving,
  lifted,
  flash,
  placeholderHeight,
  describedBy,
  onOpen,
  onAuxClick,
  onPointerDown,
  onKeyDown,
  onContextMenu,
  onFocus,
  onBlur,
}: Props) {
  if (placeholderHeight !== null) {
    return (
      <div
        data-board-placeholder={item.id}
        aria-hidden
        style={{ height: placeholderHeight }}
        {...stylex.props(styles.placeholder)}
      />
    );
  }
  return (
    <div
      data-board-card={item.id}
      role="group"
      aria-roledescription="draggable issue card"
      aria-label={`${labelOf(item)}, ${item.title}`}
      aria-describedby={describedBy}
      tabIndex={roving ? 0 : -1}
      onPointerDown={onPointerDown}
      onClick={(event) => {
        // A click anywhere on the card opens it, as in Linear; a press that moved past the drag
        // threshold is a drag, and the board swallows its click. The title button and any other
        // control inside (a chip's link, the lease's Release) handle their own click.
        if ((event.target as Element).closest("button, a, input, [role='menu']") !== null) return;
        // The same rule as the title button: a draft with no key and nothing queued has no peek.
        if (item.issueKey === null && !item.unsynced) return;
        onOpen(event);
      }}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      onFocus={onFocus}
      onBlur={onBlur}
      {...stylex.props(
        styles.wrap,
        item.issueKey !== null || item.unsynced ? styles.clickable : null,
        lifted && styles.lifted,
        flash && styles.flash,
      )}
    >
      <CardFace item={item} selected={selected} onOpen={onOpen} onAuxClick={onAuxClick} />
    </div>
  );
}

function CardFace({
  item,
  selected,
  onOpen,
  onAuxClick,
  enters = true,
}: {
  item: BoardCardItem;
  selected: boolean;
  onOpen(event?: MouseEvent<HTMLElement>): void;
  onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
  /** Whether a just-created card plays its entrance. The drag ghost never does: it is a copy, not a new card. */
  enters?: boolean;
}) {
  return (
    <IssueCard
      issueKey={item.issueKey}
      title={item.title}
      statusCategory={item.statusCategory}
      statusName={item.statusName}
      priority={item.priority}
      labels={item.labels}
      assigneeName={item.assigneeName}
      specReview={item.specReview}
      draft={item.draft}
      edited={item.edited}
      unsynced={item.unsynced}
      queued={item.queued}
      createdAt={enters ? item.createdAt : undefined}
      selected={selected}
      lease={item.lease}
      project={item.project}
      parentName={item.parentName}
      subIssues={item.subIssues}
      focusable={false}
      onOpen={onOpen}
      onAuxClick={onAuxClick}
    />
  );
}

/** The card that follows the pointer: the same face, lifted, outside the column layout. */
export function BoardGhost({
  item,
  x,
  y,
  width,
}: {
  item: BoardCardItem;
  x: number;
  y: number;
  width: number;
}): ReactNode {
  return (
    <div
      aria-hidden
      data-board-ghost
      style={{ left: x, top: y, width }}
      {...stylex.props(styles.ghost)}
    >
      <CardFace item={item} selected={false} onOpen={() => undefined} enters={false} />
    </div>
  );
}
