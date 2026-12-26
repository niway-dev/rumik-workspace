import { memo, useCallback, useMemo, useRef } from "react";
import { listGroupsOf, useStableMap, type IssueLeaseView } from "@rumik/sync-react";
import {
  IssueContextMenu,
  IssueList as SharedIssueList,
  IssueRow,
  type IssueActionsMenuProps,
} from "@rumik/web-ui";

import type { ViewGroup } from "@rumik/domain/views";

import { isSelected, openTokenOf, type BoardItem } from "@/lib/issue-board";
import { leaseChipOf } from "@/lib/replica-issues";

type Props = {
  groups: ViewGroup<BoardItem>[];
  /** Live leases by issue id: a row shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  onOpen(key: string): void;
  /** Adds an issue to a status group's section (the section's `+`). */
  onAdd?: (statusId: string) => void;
  actionsOf: (issueId: string) => IssueActionsMenuProps;
  /** Shown instead of the groups when no group has a row. */
  emptyText?: string | undefined;
};

const ListRow = memo(function ListRow({
  item,
  selected,
  lease,
  onOpen,
  actionsOf,
}: {
  item: BoardItem;
  selected: boolean;
  lease: ReturnType<typeof leaseChipOf>;
  onOpen(key: string): void;
  actionsOf(issueId: string): IssueActionsMenuProps;
}) {
  const token = openTokenOf(item);
  const open = useCallback(() => {
    if (token !== null) onOpen(token);
  }, [token, onOpen]);
  const actions = useCallback(() => actionsOf(item.id), [item.id, actionsOf]);
  return (
    <IssueContextMenu actions={actions}>
      <IssueRow {...item} selected={selected} lease={lease} onOpen={open} />
    </IssueContextMenu>
  );
});

/** The team's rows in their view groups, drawn by the shared `IssueList`: a status group has a `+`. */
export function IssueList({
  groups,
  leases,
  selectedKey,
  onOpen,
  onAdd,
  actionsOf,
  emptyText,
}: Props) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const open = useCallback((key: string) => onOpenRef.current(key), []);
  const actionsRef = useRef(actionsOf);
  actionsRef.current = actionsOf;
  const actions = useCallback((issueId: string) => actionsRef.current(issueId), []);
  const listGroups = useMemo(() => listGroupsOf(groups), [groups]);
  // `leases` is a new map after most replica changes; a chip that did not change keeps its object,
  // so memoized rows hold.
  const chips = useMemo(
    () => new Map([...leases].map(([id, lease]) => [id, leaseChipOf(lease)] as const)),
    [leases],
  );
  const leasesById = useStableMap(chips);
  const renderRow = useCallback(
    (item: BoardItem) => (
      <ListRow
        item={item}
        selected={isSelected(item, selectedKey)}
        lease={leasesById.get(item.id) ?? null}
        onOpen={open}
        actionsOf={actions}
      />
    ),
    [leasesById, selectedKey, open, actions],
  );
  return (
    <SharedIssueList
      groups={listGroups}
      onAdd={onAdd}
      emptyText={emptyText}
      renderRow={renderRow}
    />
  );
}
