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

/** What `useDocAudience` returns once ready: the facts, with no wording. */
export type DocAudienceFacts = {
  kind: "workspace" | "team" | "private";
  workspaceName: string;
  team: { key: string; memberCount: number } | null;
  sharedWith: { teamKey: string; role: "view" | "edit" }[];
};

/**
 * The "Who can see this" line of a doc, for example `Members of CORE (4) · admins can read ·
 * shared with WEB (view)`. The wording lives here, next to the scope copy, so the two cannot drift.
 */
export function describeDocAudience(audience: DocAudienceFacts): { line: string; parts: string[] } {
  const parts: string[] = [];
  if (audience.kind === "workspace") parts.push(`Everyone in ${audience.workspaceName}`);
  else if (audience.kind === "private") parts.push("Only you");
  else {
    const team = audience.team ?? { key: "this team", memberCount: 0 };
    parts.push(`Members of ${team.key} (${team.memberCount})`, "admins can read");
    if (audience.sharedWith.length > 0) {
      parts.push(
        `shared with ${audience.sharedWith.map((grant) => `${grant.teamKey} (${grant.role})`).join(", ")}`,
      );
    }
  }
  return { line: parts.join(" · "), parts };
}
