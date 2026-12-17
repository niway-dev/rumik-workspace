/**
 * Where a doc can live, and what changing it means. Pure: no editor, no Convex, no I/O. Both apps
 * use `docScopeMove` to pick the mutation, and the properties strip uses it to decide whether a
 * change needs a confirmation, so the two can never disagree.
 */

export type DocScopeKind = "workspace" | "team" | "private";

/** One destination in the Scope chip's menu. */
export type DocScopeOption = {
  /** `ws`, `team:<id>` or `user:<memberId>`. */
  scopeKey: string;
  label: string;
  kind: DocScopeKind;
  /** The team key (`DEV`), drawn as a two-letter mark. */
  teamKey?: string;
  /** The destination cannot be chosen now; `reason` says why in the menu. */
  disabled?: boolean;
  reason?: string;
};

/**
 * What a scope change does on the server:
 * - `move`: `docs.moveDoc` between the workspace and a team;
 * - `publish`: `docs.publishDoc`, a private draft goes to the workspace or a team;
 * - `private`: `docs.moveDoc` into the member's own drafts (the owner only);
 * - `none`: nothing to do.
 */
export type DocScopeMove = "none" | "move" | "publish" | "private";

export const isPrivateScope = (scopeKey: string): boolean => scopeKey.startsWith("user:");

export function docScopeMove(fromScopeKey: string, toScopeKey: string): DocScopeMove {
  if (fromScopeKey === toScopeKey) return "none";
  const from = isPrivateScope(fromScopeKey);
  const to = isPrivateScope(toScopeKey);
  // Another member's drafts are never a destination, and a draft never moves to a draft.
  if (to && from) return "none";
  if (from) return "publish";
  if (to) return "private";
  return "move";
}

/** The question asked before a move that changes who can read the doc; `null` when none is needed. */
export type DocScopeConfirmation = {
  title: string;
  description: string;
  action: string;
};

export function docScopeConfirmation(
  move: DocScopeMove,
  destinationLabel: string,
): DocScopeConfirmation | null {
  if (move === "publish") {
    return {
      title: `Publish to ${destinationLabel}?`,
      description: `Everyone in ${destinationLabel} will be able to read this doc. Its private revision history and comments are deleted when it is published.`,
      action: "Publish",
    };
  }
  if (move === "private") {
    return {
      title: "Make this doc private?",
      description:
        "Only you will see it. Everyone else loses access at once, and any cross-team shares are removed. You can publish it again later.",
      action: "Make private",
    };
  }
  return null;
}

export type DocScopeTeam = { id: string; key: string; name: string };

/**
 * The menu of the Scope chip: the workspace, every team the member belongs to, then Private.
 * Private is offered to the owner of the doc only: the server refuses anyone else.
 */
export function buildDocScopeOptions(input: {
  memberId: string;
  teams: readonly DocScopeTeam[];
  /** The viewer owns the doc, or it already is one of their drafts. */
  canMakePrivate: boolean;
}): DocScopeOption[] {
  return [
    { scopeKey: "ws", label: "Workspace", kind: "workspace" },
    ...input.teams.map(
      (team): DocScopeOption => ({
        scopeKey: `team:${team.id}`,
        label: team.name,
        kind: "team",
        teamKey: team.key,
      }),
    ),
    {
      scopeKey: `user:${input.memberId}`,
      label: "Private",
      kind: "private",
      ...(input.canMakePrivate
        ? {}
        : { disabled: true, reason: "Only the owner can make a doc private" }),
    },
  ];
}
