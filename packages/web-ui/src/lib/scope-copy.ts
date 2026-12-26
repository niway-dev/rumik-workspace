import { DIRECTORY_COPY } from "./copy/directory";
import { DOCS_COPY } from "./copy/docs";
import type { Localized } from "./copy/messages";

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

/** The four places in one language; the object is built once per set of words. */
export function scopeEntries(
  words: Localized<typeof DIRECTORY_COPY.scopes> = DIRECTORY_COPY.scopes,
): Record<ScopeKind, ScopeCopyEntry> {
  return {
    ws: {
      name: words.ws.name,
      meaning: words.ws.meaning,
      whoSees: (input) =>
        words.ws.whoSees({ workspace: input?.workspaceName ?? words.theWorkspace }),
    },
    team: {
      name: words.team.name,
      meaning: words.team.meaning,
      whoSees: (input) =>
        input?.teamName === undefined
          ? words.team.whoSeesAny
          : words.team.whoSees({ team: input.teamName }),
    },
    private: {
      name: words.private.name,
      meaning: words.private.meaning,
      whoSees: () => words.private.whoSees,
    },
    grant: {
      name: words.grant.name,
      meaning: words.grant.meaning,
      whoSees: () => words.grant.whoSees,
    },
  };
}

export const scopeCopy: Record<ScopeKind, ScopeCopyEntry> = scopeEntries();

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
export function describeDocAudience(
  audience: DocAudienceFacts,
  words: Localized<typeof DOCS_COPY.audience> = DOCS_COPY.audience,
): { line: string; parts: string[] } {
  const parts: string[] = [];
  if (audience.kind === "workspace") {
    parts.push(words.everyone({ workspace: audience.workspaceName }));
  } else if (audience.kind === "private") parts.push(words.onlyYou);
  else {
    const team = audience.team ?? { key: words.thisTeam, memberCount: 0 };
    parts.push(words.members({ team: team.key, count: team.memberCount }), words.adminsRead);
    if (audience.sharedWith.length > 0) {
      const teams = audience.sharedWith
        .map((grant) => words.grant({ team: grant.teamKey, role: words[grant.role] }))
        .join(", ");
      parts.push(words.sharedWith({ teams }));
    }
  }
  return { line: parts.join(" · "), parts };
}
