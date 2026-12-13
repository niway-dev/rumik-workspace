import { MoreHorizontal } from "lucide-react";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** A team the issue can move to (never its own). */
export type IssueMoveTarget = { id: string; name: string; key: string };

export type IssueActionsMenuLabels = {
  menu: string;
  archive: string;
  moveTo(teamName: string, teamKey: string): string;
  noTeams: string;
};

const DEFAULT_LABELS: IssueActionsMenuLabels = {
  menu: "Issue actions",
  archive: "Archive issue",
  moveTo: (name, key) => `Move to ${name} (${key})`,
  noTeams: "No other team to move to",
};

export type IssueActionsMenuProps = {
  moveTargets: IssueMoveTarget[];
  onArchive(): void;
  onMove(teamId: string): void;
  disabled?: boolean;
  /** Shown as the trigger's title (why the actions are unavailable). */
  disabledReason?: string | null;
  labels?: Partial<IssueActionsMenuLabels>;
};

/** The overflow menu of an issue: archive it, or move it to another team. */
export function IssueActionsMenu({
  moveTargets,
  onArchive,
  onMove,
  disabled = false,
  disabledReason = null,
  labels,
}: IssueActionsMenuProps) {
  const text = { ...DEFAULT_LABELS, ...labels };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={text.menu}
            title={disabledReason ?? undefined}
            disabled={disabled}
          />
        }
      >
        <MoreHorizontal size={14} aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onArchive}>{text.archive}</DropdownMenuItem>
        {moveTargets.length === 0 ? (
          <DropdownMenuItem disabled>{text.noTeams}</DropdownMenuItem>
        ) : (
          moveTargets.map((team) => (
            <DropdownMenuItem key={team.id} onClick={() => onMove(team.id)}>
              {text.moveTo(team.name, team.key)}
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
