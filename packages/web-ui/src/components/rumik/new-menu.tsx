import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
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
import { currentOs, shortcutKeysLabel, type ShortcutRef } from "../../lib/shortcuts/registry";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../ui/dropdown-menu";
import { Keycap } from "./settings/keycap";

const styles = stylex.create({
  content: { width: "280px" },
  row: { alignItems: "center", display: "flex", gap: "10px", minWidth: 0, width: "100%" },
  icon: { alignItems: "center", color: v5.ink2, display: "flex", flex: "0 0 auto" },
  iconPrivate: { color: v5.dink },
  text: { display: "flex", flex: "1 1 auto", flexDirection: "column", gap: "1px", minWidth: 0 },
  label: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 500, lineHeight: "16px" },
  note: { color: v5.ink2, fontSize: typeScale.small, lineHeight: "14px" },
  keys: { display: "inline-flex", flexShrink: 0, marginInlineStart: "auto" },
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
    issue: { label: "Issue", note: "Yours" },
    doc: { label: "Doc", note: "A private draft until you publish it" },
    note: { label: "Note", note: "Only you can see it" },
    record: { label: "Record a meeting", note: "A new note that is already recording" },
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
  /** The line under Issue when a team is resolved: "Yours, in this sprint" or "Yours". */
  issueNote?: string;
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
  keys,
}: {
  id: NewMenuItemId;
  copy: NewMenuCopy;
  isPrivate: boolean;
  note?: string;
  keys?: string | null;
}) {
  return (
    <span {...stylex.props(styles.row)}>
      <span {...stylex.props(styles.icon, isPrivate && styles.iconPrivate)}>{ICONS[id]}</span>
      <span {...stylex.props(styles.text)}>
        <span {...stylex.props(styles.label)}>{copy.items[id].label}</span>
        <span {...stylex.props(styles.note)}>{note ?? copy.items[id].note}</span>
      </span>
      {keys === null || keys === undefined || keys === "" ? null : (
        <span {...stylex.props(styles.keys)}>
          <Keycap>{keys}</Keycap>
        </span>
      )}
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
  issueNote,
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
  const os = currentOs();
  const keyOf = (ref: ShortcutRef) => shortcutKeysLabel(ref, app, os);
  const keysOf = (id: NewMenuItemId): string | null => {
    if (id === "issue") return keyOf("createIssue");
    if (id === "note") return keyOf("newNote");
    return null;
  };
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
              keys={keysOf(item.id)}
              {...(item.id === "issue"
                ? {
                    note:
                      target.kind === "none" ? copy.noTeam : (issueNote ?? copy.items.issue.note),
                  }
                : {})}
            />
          );
          if (item.id !== "issue") {
            return (
              <DropdownMenuItem
                key={item.id}
                data-testid={`new-${item.id}`}
                onClick={handlers[item.id]}
                style={{ minHeight: "44px" }}
              >
                {entry}
              </DropdownMenuItem>
            );
          }
          if (target.kind === "choose") {
            return (
              <DropdownMenuSub key={item.id}>
                <DropdownMenuSubTrigger data-testid="new-issue" style={{ minHeight: "44px" }}>
                  {entry}
                </DropdownMenuSubTrigger>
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
              style={{ minHeight: "44px" }}
            >
              {entry}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
