// The one source of copy for the four places a doc can live: the workspace, a team, Private and a
// grant (a team doc shared with another team). The "Where things live" cards, the docs explorer
// tooltips and "Who can see this" all read it, so the explanation cannot drift between screens.

export type ScopeKind = "ws" | "team" | "private" | "grant";

export type ScopeCopyInput = { workspaceName?: string; teamName?: string };

export type ScopeCopyEntry = {
  /** The label of the place: a section title, a card title. */
  name: string;
  /** One line on what lives there. */
  meaning: string;
  /** Who can see it, as a sentence. */
  whoSees: (input?: ScopeCopyInput) => string;
};

export const scopeCopy: Record<ScopeKind, ScopeCopyEntry> = {
  ws: {
    name: "Workspace",
    meaning: "Docs and projects the whole workspace shares.",
    whoSees: (input) =>
      `Everyone in ${input?.workspaceName ?? "the workspace"} reads and writes. Folders: admins.`,
  },
  team: {
    name: "Team",
    meaning: "A team's issues and docs.",
    whoSees: (input) =>
      `${input?.teamName === undefined ? "A team's" : `${input.teamName}'s`} issues and docs belong to its members. Admins can read every team, but write only after joining.`,
  },
  private: {
    name: "Private",
    meaning: "Your own drafts, until you publish them.",
    whoSees: () => "Only you. Not even admins.",
  },
  grant: {
    name: "Shared with a team",
    meaning: "A team doc lent to another team, to view or to edit.",
    whoSees: () => "The team it is lent to, besides the team that owns it. Read online only.",
  },
};

/** The kind of a scope key: `ws`, `team:<id>` or `user:<id>`; anything else is not a place. */
export function scopeKindOf(scopeKey: string): Exclude<ScopeKind, "grant"> | null {
  if (scopeKey === "ws") return "ws";
  if (scopeKey.startsWith("team:")) return "team";
  if (scopeKey.startsWith("user:")) return "private";
  return null;
}
