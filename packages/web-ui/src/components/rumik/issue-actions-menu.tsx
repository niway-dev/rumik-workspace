import { MoreHorizontal } from "lucide-react";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** A team the issue can move to (never its own). */
export type IssueMoveTarget = { id: string; name: string; key: string };

export type IssueActionsMenuLabels = {
  menu: string;
  archive: string;
  moveTo(teamName: string, teamKey: string): string;
  copyLink: string;
  copyId: string;
  copyBranch: string;
};

const DEFAULT_LABELS: IssueActionsMenuLabels = {
  menu: "Issue actions",
  archive: "Archive issue",
  moveTo: (name, key) => `Move to ${name} (${key})`,
  copyLink: "Copy link",
  copyId: "Copy ID",
  copyBranch: "Copy branch name",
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
  /** Shown as the title of what is unavailable (why it is). */
  disabledReason?: string | null;
  labels?: Partial<IssueActionsMenuLabels>;
};

/**
 * The overflow menu of an issue: copy its link, ID or branch name, move it to another team, or
 * archive it. "Move to team" is absent when there is no other team (a disabled row would only be
 * noise), and each copy row appears only when the screen can do it.
 */
export function IssueActionsMenu({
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
  labels,
}: IssueActionsMenuProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const hasCopy = onCopyLink !== undefined || onCopyId !== undefined || onCopyBranch !== undefined;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.menu}
            title={hasCopy ? undefined : (disabledReason ?? undefined)}
            disabled={disabled && !hasCopy}
          />
        }
      >
        <MoreHorizontal size={14} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {onCopyLink === undefined ? null : (
          <DropdownMenuItem onClick={onCopyLink}>{text.copyLink}</DropdownMenuItem>
        )}
        {onCopyId === undefined ? null : (
          <DropdownMenuItem disabled={copyIdDisabled} onClick={onCopyId}>
            {text.copyId}
          </DropdownMenuItem>
        )}
        {onCopyBranch === undefined ? null : (
          <DropdownMenuItem disabled={copyBranchDisabled} onClick={onCopyBranch}>
            {text.copyBranch}
          </DropdownMenuItem>
        )}
        {hasCopy && moveTargets.length > 0 ? <DropdownMenuSeparator /> : null}
        {moveTargets.map((team) => (
          <DropdownMenuItem
            key={team.id}
            disabled={disabled}
            title={disabled ? (disabledReason ?? undefined) : undefined}
            onClick={() => onMove(team.id)}
          >
            {text.moveTo(team.name, team.key)}
          </DropdownMenuItem>
        ))}
        {hasCopy || moveTargets.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem
          disabled={disabled}
          title={disabled ? (disabledReason ?? undefined) : undefined}
          onClick={onArchive}
        >
          {text.archive}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
