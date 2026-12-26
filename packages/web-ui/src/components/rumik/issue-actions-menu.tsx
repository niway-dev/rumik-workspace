import type { ReactNode } from "react";
import { useUiCopy } from "../../lib/copy/context";
import { type MenuEntry, RowContextMenu, RowMenuButton } from "./row-menu";

/** A team the issue can move to (never its own). */
export type IssueMoveTarget = { id: string; name: string; key: string };

export type IssueActionsMenuLabels = {
  menu: string;
  archive: string;
  /** Shown under Archive and Delete, so the two are told apart before choosing. */
  archiveHint: string;
  delete: string;
  deleteHint: string;
  moveTo(teamName: string, teamKey: string): string;
  copyLink: string;
  copyId: string;
  copyBranch: string;
};

export type IssueActionsMenuProps = {
  moveTargets: IssueMoveTarget[];
  onArchive(): void;
  onMove(teamId: string): void;
  /** Adds "Copy link" when given. */
  onCopyLink?(): void;
  /** Adds "Copy ID" when given. */
  onCopyId?(): void;
  /** Adds "Copy branch name" when given. */
  onCopyBranch?(): void;
  /** Turns "Copy branch name" off, for an issue that has no number yet. */
  copyBranchDisabled?: boolean;
  /** Turns "Copy ID" off, for an issue that has no number yet. */
  copyIdDisabled?: boolean;
  /**
   * Archive and Move are unavailable. With copy rows the menu still opens (copying changes
   * nothing); without them the whole trigger is disabled.
   */
  disabled?: boolean;
  /** Why it is unavailable: under Archive, and the title of the other unavailable controls. */
  disabledReason?: string | null;
  /** Adds "Delete issue", last, when given. */
  onDelete?(): void;
  /** Delete has its own condition: unlike Archive and Move it is also queued offline. */
  deleteDisabled?: boolean;
  /** Takes the place of the helper text under Delete while it is off. */
  deleteDisabledReason?: string | null;
  labels?: Partial<IssueActionsMenuLabels>;
  selection?: (() => MenuEntry[]) | undefined;
};

export function useIssueMenuText(labels?: Partial<IssueActionsMenuLabels>): IssueActionsMenuLabels {
  const copy = useUiCopy().issues.actions;
  return { ...copy, moveTo: (name, key) => copy.moveTo({ name, key }), ...labels };
}

/**
 * The actions of one issue: copy its link, ID or branch name, move it to another team, archive it
 * or delete it. "Move to team" is absent when there is no other team (a disabled row would only be
 * noise), and each copy row appears only when the screen can do it.
 */
export function issueMenuEntries(
  {
    moveTargets,
    onArchive,
    onMove,
    onCopyLink,
    onCopyId,
    onCopyBranch,
    copyBranchDisabled = false,
    copyIdDisabled = false,
    disabled = false,
    disabledReason = null,
    onDelete,
    deleteDisabled = false,
    deleteDisabledReason = null,
  }: IssueActionsMenuProps,
  text: IssueActionsMenuLabels,
): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (onCopyLink !== undefined) {
    entries.push({ kind: "item", id: "copy-link", label: text.copyLink, onSelect: onCopyLink });
  }
  if (onCopyId !== undefined) {
    entries.push({
      kind: "item",
      id: "copy-id",
      label: text.copyId,
      disabled: copyIdDisabled,
      onSelect: onCopyId,
    });
  }
  if (onCopyBranch !== undefined) {
    entries.push({
      kind: "item",
      id: "copy-branch",
      label: text.copyBranch,
      disabled: copyBranchDisabled,
      onSelect: onCopyBranch,
    });
  }
  if (entries.length > 0 && moveTargets.length > 0) {
    entries.push({ kind: "separator", id: "after-copy" });
  }
  for (const team of moveTargets) {
    entries.push({
      kind: "item",
      id: `move-${team.id}`,
      label: text.moveTo(team.name, team.key),
      disabled,
      title: disabled ? (disabledReason ?? undefined) : undefined,
      onSelect: () => onMove(team.id),
    });
  }
  if (entries.length > 0) entries.push({ kind: "separator", id: "before-archive" });
  // Show the reason as text, not as a `title`: docs/features/issues.md (Archive and move).
  entries.push({
    kind: "item",
    id: "archive",
    label: text.archive,
    hint: (disabled ? disabledReason : null) ?? text.archiveHint,
    disabled,
    onSelect: onArchive,
  });
  if (onDelete !== undefined) {
    entries.push({ kind: "separator", id: "before-delete" });
    entries.push({
      kind: "item",
      id: "delete",
      label: text.delete,
      hint: (deleteDisabled ? deleteDisabledReason : null) ?? text.deleteHint,
      disabled: deleteDisabled,
      destructive: true,
      onSelect: onDelete,
    });
  }
  return entries;
}

export function IssueActionsMenu(props: IssueActionsMenuProps) {
  const text = useIssueMenuText(props.labels);
  const { onCopyLink, onCopyId, onCopyBranch, onDelete } = props;
  const hasCopy = onCopyLink !== undefined || onCopyId !== undefined || onCopyBranch !== undefined;
  const canDelete = onDelete !== undefined && !(props.deleteDisabled ?? false);
  const off = (props.disabled ?? false) && !hasCopy && !canDelete;
  return (
    <RowMenuButton
      label={text.menu}
      title={off ? (props.disabledReason ?? undefined) : undefined}
      disabled={off}
      entries={() => issueMenuEntries(props, text)}
    />
  );
}

/**
 * `children` (a list row) with the issue's actions on right click. `actions` is read when the menu
 * opens, so a row can keep one stable callback and stay memoized.
 */
export function IssueContextMenu({
  actions,
  children,
}: {
  actions: () => IssueActionsMenuProps;
  children: ReactNode;
}) {
  const text = useIssueMenuText();
  return (
    <RowContextMenu
      label={text.menu}
      entries={() => {
        const props = actions();
        return props.selection?.() ?? issueMenuEntries(props, { ...text, ...props.labels });
      }}
    >
      {children}
    </RowContextMenu>
  );
}
