import { memo, useCallback, useMemo, useRef } from "react";
import { listGroupsOf, useStableMap, type IssueLeaseView, type StatusRow } from "@rumik/sync-react";
import {
  IssueContextMenu,
  IssueList as SharedIssueList,
  IssueRow,
  type IssueActionsMenuProps,
  type IssueSelection,
} from "@rumik/web-ui";

import type { ViewGroup } from "@rumik/domain/views";

import { isSelected, openTokenOf, type BoardItem } from "@/lib/issue-board";
import { leaseChipOf } from "@/lib/replica-issues";

type Props = {
  groups: ViewGroup<BoardItem>[];
  /** The team's statuses: one with no row is still drawn when the view groups by status. */
  statuses: readonly StatusRow[];
  /** Live leases by issue id: a row shows the agent that holds its issue. */
  leases: Map<string, IssueLeaseView>;
  selectedKey: string | undefined;
  openId: string | null;
  /** An issue just created, whose row is about to take focus. */
  focusId: string | null;
  onOpen(key: string): void;
  /** Adds an issue to a status group's section (the section's `+`). */
  onAdd?: (statusId: string) => void;
  actionsOf: (issueId: string) => IssueActionsMenuProps;
  /** Shown instead of the groups when no group has a row. */
  emptyText?: string | undefined;
  selection?: IssueSelection | undefined;
};

const ListRow = memo(function ListRow({
  item,
  selected,
  lease,
  onOpen,
  actionsOf,
  checked,
  onCheck,
  blockedReason,
}: {
  item: BoardItem;
  selected: boolean;
  lease: ReturnType<typeof leaseChipOf>;
  onOpen(key: string): void;
  actionsOf(issueId: string): IssueActionsMenuProps;
  checked: boolean;
  onCheck: IssueSelection["check"] | undefined;
  blockedReason: string | undefined;
}) {
  const token = openTokenOf(item);
  const open = useCallback(() => {
    if (token !== null) onOpen(token);
  }, [token, onOpen]);
  const actions = useCallback(() => actionsOf(item.id), [item.id, actionsOf]);
  const check = useCallback((range: boolean) => onCheck?.(item.id, range), [item.id, onCheck]);
  return (
    <IssueContextMenu actions={actions}>
      <IssueRow
        {...item}
        selected={selected}
        lease={lease}
        onOpen={open}
        checked={checked}
        onCheck={onCheck === undefined ? undefined : check}
        checkDisabledReason={blockedReason}
      />
    </IssueContextMenu>
  );
});

/** The team's rows in their view groups, drawn by the shared `IssueList`: a status group has a `+`. */
export function IssueList({
  groups,
  statuses,
  leases,
  selectedKey,
  openId,
  focusId,
  onOpen,
  onAdd,
  actionsOf,
  emptyText,
  selection,
}: Props) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const open = useCallback((key: string) => onOpenRef.current(key), []);
  const actionsRef = useRef(actionsOf);
  actionsRef.current = actionsOf;
  const actions = useCallback((issueId: string) => actionsRef.current(issueId), []);
  const listGroups = useMemo(() => listGroupsOf(groups, statuses), [groups, statuses]);
  // `leases` is a new map after most replica changes; a chip that did not change keeps its object,
  // so memoized rows hold.
  const chips = useMemo(
    () => new Map([...leases].map(([id, lease]) => [id, leaseChipOf(lease)] as const)),
    [leases],
  );
  const leasesById = useStableMap(chips);
  const checkedIds = selection?.ids;
  const check = selection?.check;
  const blockedReason = selection?.blockedReason ?? undefined;
  const renderRow = useCallback(
    (item: BoardItem) => (
      <ListRow
        item={item}
        selected={isSelected(item, selectedKey)}
        lease={leasesById.get(item.id) ?? null}
        onOpen={open}
        actionsOf={actions}
        checked={checkedIds?.has(item.id) ?? false}
        onCheck={check}
        blockedReason={blockedReason}
      />
    ),
    [leasesById, selectedKey, open, actions, checkedIds, check, blockedReason],
  );
  return (
    <SharedIssueList
      groups={listGroups}
      onAdd={onAdd}
      emptyText={emptyText}
      renderRow={renderRow}
      selecting={(checkedIds?.size ?? 0) > 0}
      onVisibleChange={selection?.setOrder}
      openId={openId}
      focusId={focusId}
    />
  );
}
