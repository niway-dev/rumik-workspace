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

/** The team's rows in their view groups, drawn by the shared `IssueList`: a status group has a `+`. */
export function IssueList({ groups, leases, selectedKey, onOpen, onAdd, emptyText }: Props) {
  return (
    <SharedIssueList
      groups={listGroupsOf(groups)}
      onAdd={onAdd}
      emptyText={emptyText}
      renderRow={(item) => (
        <IssueRow
          {...item}
          selected={isSelected(item, selectedKey)}
          lease={leaseChipOf(leases.get(item.id))}
          onOpen={() => {
            const token = openTokenOf(item);
            if (token !== null) onOpen(token);
          }}
        />
      )}
    />
  );
}
