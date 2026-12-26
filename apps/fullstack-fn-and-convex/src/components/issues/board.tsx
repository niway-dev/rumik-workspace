import { useMemo } from "react";
import { useStableItems, type IssueLeaseView } from "@rumik/sync-react";
import {
  IssueBoard,
  type BoardCardItem,
  type BoardColumnData,
  type BoardMove,
  type IssueActionsMenuProps,
  type IssueSelection,
} from "@rumik/web-ui";

import { isSelected, openTokenOf, type BoardColumn, type BoardItem } from "@/lib/issue-board";
import { leaseChipOf } from "@/lib/replica-issues";

type Props = {
  columns: BoardColumn[];
  /** Live leases by issue id: a card shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  onOpen(key: string): void;
  /** Omitted when the member cannot create issues in this team: the `+` buttons are not shown. */
  onAdd?: (statusId: string) => void;
  actionsOf: (issueId: string) => IssueActionsMenuProps;
  /** `manual`: the cards' order is their `sortKey`; any other view order only changes the status. */
  ordering?: "manual" | "sorted";
  /** Why a card cannot move right now, or `null`. */
  moveBlock?: (item: BoardItem) => string | null;
  /** One `updateIssue` patch per move; omitted, the board is not draggable. */
  onMove?: (move: BoardMove) => void | Promise<unknown>;
  onRefuse?: (reason: string) => void;
  canReleaseLease?: (item: BoardItem) => boolean;
  onReleaseLease?: (item: BoardItem) => void | Promise<unknown>;
  /** Cards whose move waits in the outbox (offline). */
  queuedIds?: ReadonlySet<string>;
  selection?: IssueSelection | undefined;
  /** S, P and A stand down while the peek is open. */
  shortcutsBlocked?: boolean;
};

const NO_QUEUE: ReadonlySet<string> = new Set();

/** One column per status; empty columns stay; draft cards sit above the live ones. */
export function Board({
  columns,
  leases,
  selectedKey,
  onOpen,
  onAdd,
  actionsOf,
  ordering = "manual",
  moveBlock,
  onMove,
  onRefuse,
  canReleaseLease,
  onReleaseLease,
  queuedIds = NO_QUEUE,
  selection,
  shortcutsBlocked,
}: Props) {
  const byId = useMemo(
    () => new Map(columns.flatMap((column) => column.items).map((item) => [item.id, item])),
    [columns],
  );
  const cardColumns: BoardColumnData[] = useMemo(
    () =>
      columns.map(({ status, items }) => ({
        status: { id: status.id, name: status.name, category: status.category },
        items: items.map<BoardCardItem>((item) => ({
          ...item,
          lease: leaseChipOf(leases.get(item.id)),
          queued: queuedIds.has(item.id),
        })),
      })),
    [columns, leases, queuedIds],
  );
  // A second pass: the lease chip and the queued flag above make a new object for every card.
  const data = useStableItems(cardColumns);
  const selectedId = columns
    .flatMap((column) => column.items)
    .find((item) => isSelected(item, selectedKey))?.id;
  const original = (item: BoardCardItem) => byId.get(item.id) ?? (item as BoardItem);

  return (
    <IssueBoard
      columns={data}
      ordering={ordering}
      selectedId={selectedId}
      moveBlock={(item) =>
        onMove === undefined
          ? "You can only view this team, so you can't move its issues."
          : (moveBlock?.(original(item)) ?? null)
      }
      onMove={(move) => onMove?.(move)}
      onRefuse={onRefuse}
      canReleaseLease={
        canReleaseLease === undefined ? undefined : (item) => canReleaseLease(original(item))
      }
      onReleaseLease={
        onReleaseLease === undefined ? undefined : (item) => onReleaseLease(original(item))
      }
      onOpen={(item) => {
        const token = openTokenOf(original(item));
        if (token !== null) onOpen(token);
      }}
      onAdd={onAdd}
      cardActions={(item) => actionsOf(item.id)}
      selection={
        selection === undefined
          ? undefined
          : { ids: selection.ids, toggle: (id) => selection.check(id, false) }
      }
      onVisibleChange={selection?.setOrder}
      shortcutApp="web"
      shortcutsBlocked={shortcutsBlocked}
    />
  );
}
