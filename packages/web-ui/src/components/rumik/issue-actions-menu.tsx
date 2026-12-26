import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal } from "lucide-react";
import { useId } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

const styles = stylex.create({
  menu: { maxWidth: "min(320px, calc(100vw - 24px))" },
  option: { display: "flex", flexDirection: "column", gap: "2px", whiteSpace: "normal" },
  hint: { color: v5.ink3, fontSize: "11.5px" },
});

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

const DEFAULT_LABELS: IssueActionsMenuLabels = {
  menu: "Issue actions",
  archive: "Archive issue",
  archiveHint: "Keep, hidden from lists",
  delete: "Delete issue",
  deleteHint: "Trash for 30 days",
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
  /** Why it is unavailable: under Archive, and the title of the other unavailable controls. */
  disabledReason?: string | null;
  /** Adds "Delete issue", last, when given. */
  onDelete?(): void;
  /** Delete has its own condition: unlike Archive and Move it is also queued offline. */
  deleteDisabled?: boolean;
  /** Takes the place of the helper text under Delete while it is off. */
  deleteDisabledReason?: string | null;
  labels?: Partial<IssueActionsMenuLabels>;
};

/**
 * The overflow menu of an issue: copy its link, ID or branch name, move it to another team,
 * archive it or delete it. "Move to team" is absent when there is no other team (a disabled row would only be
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
  onDelete,
  deleteDisabled = false,
  deleteDisabledReason = null,
  labels,
}: IssueActionsMenuProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  const hasCopy = onCopyLink !== undefined || onCopyId !== undefined || onCopyBranch !== undefined;
  const id = useId();
  const canDelete = onDelete !== undefined && !deleteDisabled;
  const off = disabled && !hasCopy && !canDelete;
  // A disabled row takes no pointer events, so a `title` there is never read: the reason is shown.
  const archiveNote = (disabled ? disabledReason : null) ?? text.archiveHint;
  const deleteNote = (deleteDisabled ? deleteDisabledReason : null) ?? text.deleteHint;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.menu}
            title={off ? (disabledReason ?? undefined) : undefined}
            disabled={off}
          />
        }
      >
        <MoreHorizontal size={14} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" {...stylex.props(styles.menu)}>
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
          aria-label={text.archive}
          aria-describedby={`${id}-archive`}
          disabled={disabled}
          onClick={onArchive}
        >
          <span {...stylex.props(styles.option)}>
            <span>{text.archive}</span>
            <span id={`${id}-archive`} {...stylex.props(styles.hint)}>
              {archiveNote}
            </span>
          </span>
        </DropdownMenuItem>
        {onDelete === undefined ? null : (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              aria-label={text.delete}
              aria-describedby={`${id}-delete`}
              disabled={deleteDisabled}
              onClick={onDelete}
            >
              <span {...stylex.props(styles.option)}>
                <span>{text.delete}</span>
                <span id={`${id}-delete`} {...stylex.props(styles.hint)}>
                  {deleteNote}
                </span>
              </span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
