import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import {
  memo,
  type MouseEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
} from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { IssueCard } from "../issue-card";
import { useUiCopy } from "../../../lib/copy/context";
import { labelOf, type BoardCardItem } from "./board-model";

const styles = stylex.create({
  // `flexShrink: 0`: the column's stack has a bounded height and must scroll, not squeeze its cards.
  wrap: {
    borderRadius: radii.card,
    flexShrink: 0,
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    userSelect: "none",
  },
  // The selected frame already reaches 1px out: the focus ring overlaps it, so together they read as
  // one 3px frame, still thicker than the 2px of a selected card without focus.
  selected: { outlineOffset: "0px" },
  // The whole card opens the issue, so all of it shows the hand, not only the title.
  clickable: { cursor: "pointer" },
  lifted: { boxShadow: v5.shadow, transform: "scale(1.02)" },
  flash: { boxShadow: `0 0 0 2px ${v5Accent.acc}` },
  checked: { boxShadow: `0 0 0 2px ${v5Accent.acc}` },
  placeholder: {
    borderColor: v5.line2,
    borderRadius: radii.card,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    flexShrink: 0,
    opacity: 0.7,
  },
  ghost: {
    boxShadow: v5.shadow,
    left: 0,
    opacity: 0.96,
    pointerEvents: "none",
    position: "fixed",
    top: 0,
    transform: "scale(1.02)",
    zIndex: layers.popover,
  },
});

/** Stable board handlers: each takes the card it acts on, so a card's props keep their identity. */
export type BoardCardHandlers = {
  open(item: BoardCardItem, event?: MouseEvent<HTMLElement>): void;
  auxClick(item: BoardCardItem, event: MouseEvent<HTMLElement>): void;
  pointerDown(item: BoardCardItem, event: PointerEvent<HTMLDivElement>): void;
  keyDown(item: BoardCardItem, event: KeyboardEvent<HTMLDivElement>): void;
  contextMenu(item: BoardCardItem, event: MouseEvent<HTMLDivElement>): void;
  /** `far`: the card had no content yet, and it is replaced once it is built. */
  focus(item: BoardCardItem, far: boolean): void;
  blur(item: BoardCardItem): void;
};

type Props = {
  item: BoardCardItem;
  selected: boolean;
  /** The one card in the tab order. */
  roving: boolean;
  /** Lifted from the keyboard: the card shows the lift but stays where it was. */
  lifted: boolean;
  checked?: boolean;
  /** The card that was just moved; it flashes once. */
  flash: boolean;
  /** A pointer drag holds this card: its slot shows a dashed placeholder. */
  placeholderHeight: number | null;
  describedBy: string;
  handlers: BoardCardHandlers;
  /** The height to keep while the card is far from the screen; `null` builds its content. */
  farHeight: number | null;
};

/** Everything `IssueCard` draws, plus the handles the board needs to find, focus and drag it. */
export const BoardCard = memo(function BoardCard({
  item,
  selected,
  roving,
  lifted,
  flash,
  placeholderHeight,
  describedBy,
  handlers,
  farHeight,
  checked = false,
}: Props) {
  const copy = useUiCopy().issues.board;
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
      data-board-lifted={lifted ? true : undefined}
      data-checked={checked ? true : undefined}
      role="group"
      aria-roledescription={copy.cardRole}
      aria-label={`${labelOf(item)}, ${item.title}`}
      aria-describedby={describedBy}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the board moves focus across its cards.
      tabIndex={roving ? 0 : -1}
      onPointerDown={(event) => handlers.pointerDown(item, event)}
      onClick={(event) => {
        // A click anywhere on the card opens it, as in Linear; a press that moved past the drag
        // threshold is a drag, and the board swallows its click. The title button and any other
        // control inside (a chip's link, the lease's Release) handle their own click.
        if ((event.target as Element).closest("button, a, input, [role='menu']") !== null) return;
        // The same rule as the title button: a draft with no key and nothing queued has no peek.
        if (item.issueKey === null && !item.unsynced) return;
        handlers.open(item, event);
      }}
      onKeyDown={(event) => handlers.keyDown(item, event)}
      onContextMenu={(event) => handlers.contextMenu(item, event)}
      onFocus={(event) => {
        // A click on the title focuses its button, which is not a tab stop: the board keys would
        // stop working and a second focus ring would show inside the card. The card takes it.
        if ((event.target as Element).matches("[data-issue-title]")) {
          event.currentTarget.focus({ preventScroll: true });
          return;
        }
        handlers.focus(item, farHeight !== null);
      }}
      onBlur={() => handlers.blur(item)}
      style={farHeight === null ? undefined : { height: farHeight }}
      {...stylex.props(
        styles.wrap,
        item.issueKey !== null || item.unsynced ? styles.clickable : null,
        selected && styles.selected,
        lifted && styles.lifted,
        flash && styles.flash,
        checked && styles.checked,
      )}
    >
      {farHeight === null ? (
        <CardFace
          item={item}
          selected={selected}
          onOpen={(event) => handlers.open(item, event)}
          onAuxClick={(event) => handlers.auxClick(item, event)}
        />
      ) : null}
    </div>
  );
});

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

/**
 * The card that follows the pointer: the same face, lifted, outside the column layout. The board
 * positions it directly through `ghostRef` on every pointermove, without re-rendering.
 */
export function BoardGhost({
  item,
  width,
  ghostRef,
}: {
  item: BoardCardItem;
  width: number;
  ghostRef: Ref<HTMLDivElement>;
}): ReactNode {
  return (
    <div
      ref={ghostRef}
      aria-hidden
      data-board-ghost
      style={{ width }}
      {...stylex.props(styles.ghost)}
    >
      <CardFace item={item} selected={false} onOpen={() => undefined} enters={false} />
    </div>
  );
}
