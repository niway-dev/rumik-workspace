import { useCallback, useMemo, useRef } from "react";
import { listGroupsOf, type IssueLeaseView } from "@rumik/sync-react";
import { IssueList as SharedIssueList, IssueRow } from "@rumik/web-ui";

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
  /** Shown instead of the groups when no group has a row. */
  emptyText?: string | undefined;
};

function ListRow({
  item,
  selected,
  lease,
  onOpen,
}: {
  item: BoardItem;
  selected: boolean;
  lease: ReturnType<typeof leaseChipOf>;
  onOpen(key: string): void;
}) {
  const token = openTokenOf(item);
  const open = useCallback(() => {
    if (token !== null) onOpen(token);
  }, [token, onOpen]);
  return <IssueRow {...item} selected={selected} lease={lease} onOpen={open} />;
}

/** The team's rows in their view groups, drawn by the shared `IssueList`: a status group has a `+`. */
export function IssueList({ groups, leases, selectedKey, onOpen, onAdd, emptyText }: Props) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const open = useCallback((key: string) => onOpenRef.current(key), []);
  const listGroups = useMemo(() => listGroupsOf(groups), [groups]);
  // One stable chip object per issue while the lease rows do not change, so memoized rows hold.
  const leasesById = useMemo(
    () => new Map([...leases].map(([id, lease]) => [id, leaseChipOf(lease)] as const)),
    [leases],
  );
  const renderRow = useCallback(
    (item: BoardItem) => (
      <ListRow
        item={item}
        selected={isSelected(item, selectedKey)}
        lease={leasesById.get(item.id) ?? null}
        onOpen={open}
      />
    ),
    [leasesById, selectedKey, open],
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
