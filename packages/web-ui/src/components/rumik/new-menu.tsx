import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { BookText, CircleDot, Mic, NotebookPen } from "lucide-react";
import type { ReactNode } from "react";
import {
  newMenuItemsForApp,
  resolveNewIssueTarget,
  type NewMenuItemId,
  type NewMenuTeam,
} from "../../lib/navigation/new-menu";
import type { AppId } from "../../lib/navigation/areas";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";

const styles = stylex.create({
  content: { width: "300px" },
  row: { alignItems: "center", display: "flex", gap: "10px", minWidth: 0, width: "100%" },
  tile: {
    alignItems: "center",
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    flex: "0 0 auto",
    height: "28px",
    justifyContent: "center",
    width: "28px",
  },
  // Notes and meetings are private to the person: the same dashed edge as the Notes area.
  tilePrivate: { borderStyle: "dashed", color: v5.dbadge },
  text: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 },
  label: { color: v5.ink, fontSize: typeScale.ui, lineHeight: "16px" },
  note: { color: v5.ink3, fontSize: typeScale.small, lineHeight: "14px" },
});

/** The words of the menu. The apps pass their own (localized) copy; English is the default. */
export type NewMenuCopy = {
  items: Record<NewMenuItemId, { label: string; note: string }>;
  /** The heading of the team choice, shown when an issue has no team on screen to start in. */
  chooseTeam: string;
  /** What the Issue entry says for a member who has no team yet. */
  noTeam: string;
};

export const NEW_MENU_COPY: NewMenuCopy = {
  items: {
    issue: { label: "Issue", note: "Track work for a team" },
    doc: { label: "Doc", note: "Write a spec or a page" },
    note: { label: "Note", note: "A private note, only for you" },
    record: { label: "Record a meeting", note: "Capture it as a private note" },
  },
  chooseTeam: "Which team?",
  noTeam: "Join a team to create issues",
};

const ICONS: Record<NewMenuItemId, ReactNode> = {
  issue: <CircleDot size={15} />,
  doc: <BookText size={15} />,
  note: <NotebookPen size={15} />,
  record: <Mic size={15} />,
};

export type NewMenuProps = {
  app: AppId;
  /** The rail's New button: a `DropdownMenuTrigger`. */
  trigger: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  copy?: NewMenuCopy;
  /** The teams the member belongs to, for New → Issue. */
  teams: readonly NewMenuTeam[];
  /** The team on screen, which New → Issue starts in. */
  contextTeamId?: string | null;
  onIssue: (teamId: string) => void;
  onDoc?: () => void;
  onNote?: () => void;
  onRecord?: () => void;
};

function Entry({
  id,
  copy,
  isPrivate,
  note,
}: {
  id: NewMenuItemId;
  copy: NewMenuCopy;
  isPrivate: boolean;
  note?: string;
}) {
  return (
    <span {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.tile, isPrivate && styles.tilePrivate)}>{ICONS[id]}</span>
      <span {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.label)}>{copy.items[id].label}</span>
        <span {...stylex.props(styles.note)}>{note ?? copy.items[id].note}</span>
      </span>
    </span>
  );
}

/**
 * The rail's New menu: Issue and Doc, and on the desktop Note and Record a meeting. Issue starts
 * in the team on screen; without one it opens a team choice, so an issue is never created in a
 * team the member did not pick. The menu only offers what the app handed a handler for.
 */
export function NewMenu({
  app,
  trigger,
  open,
  onOpenChange,
  copy = NEW_MENU_COPY,
  teams,
  contextTeamId,
  onIssue,
  onDoc,
  onNote,
  onRecord,
}: NewMenuProps) {
  const handlers: Record<NewMenuItemId, (() => void) | undefined> = {
    issue: () => undefined,
    doc: onDoc,
    note: onNote,
    record: onRecord,
  };
  const target = resolveNewIssueTarget(teams, contextTeamId);
  const entries = newMenuItemsForApp(app).filter((item) => handlers[item.id] !== undefined);
  return (
    <DropdownMenu {...(open === undefined ? {} : { open })} onOpenChange={onOpenChange}>
      {trigger}
      <DropdownMenuContent align="start" side="right" {...stylex.props(styles.content)}>
        {entries.map((item) => {
          const entry = (
            <Entry
              id={item.id}
              copy={copy}
              isPrivate={item.private}
              {...(item.id === "issue" && target.kind === "none" ? { note: copy.noTeam } : {})}
            />
          );
          if (item.id !== "issue") {
            return (
              <DropdownMenuItem
                key={item.id}
                data-testid={`new-${item.id}`}
                onClick={handlers[item.id]}
              >
                {entry}
              </DropdownMenuItem>
            );
          }
          if (target.kind === "choose") {
            return (
              <DropdownMenuSub key={item.id}>
                <DropdownMenuSubTrigger data-testid="new-issue">{entry}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuLabel>{copy.chooseTeam}</DropdownMenuLabel>
                  {teams.map((team) => (
                    <DropdownMenuItem
                      key={team.id}
                      data-testid={`new-issue-team-${team.id}`}
                      onClick={() => onIssue(team.id)}
                    >
                      {team.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          }
          return (
            <DropdownMenuItem
              key={item.id}
              data-testid="new-issue"
              disabled={target.kind === "none"}
              onClick={() => {
                if (target.kind === "team") onIssue(target.teamId);
              }}
            >
              {entry}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
